const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { ClassRegistry } = require("../src/domain/constants/classes");
const { ATTENDANCE_STATUS } = require("../src/domain/constants/attendanceStatus");
const { validateCharacterName, validateClassName } = require("../src/domain/validation/memberValidation");
const { ApplicationError } = require("../src/domain/errors/ApplicationError");
const { PermissionService } = require("../src/application/services/PermissionService");
const { RegistrationService } = require("../src/application/services/RegistrationService");
const { EventService } = require("../src/application/services/EventService");
const { AttendanceService } = require("../src/application/services/AttendanceService");
const { WriteQueue } = require("../src/application/services/WriteQueue");
const { JsonGuildDataStore } = require("../src/infrastructure/persistence/JsonGuildDataStore");
const { JsonGuildTableRepository } = require("../src/infrastructure/persistence/JsonGuildTableRepository");
const { JsonGuildClassRosterRepository } = require("../src/infrastructure/persistence/JsonGuildClassRosterRepository");
const { JsonGuildConfigRepository } = require("../src/infrastructure/config/JsonGuildConfigRepository");
const { AttendanceEmbedBuilder } = require("../src/presentation/builders/AttendanceEmbedBuilder");
const { DiscordInteractionAdapter } = require("../src/presentation/DiscordInteractionAdapter");
const { DiscordMessageService } = require("../src/infrastructure/discord/DiscordMessageService");

function createHarness() {
  const state = { members: [], events: [], attendance: [] };
  const memberRepository = {
    async list() { return structuredClone(state.members); },
    async saveAll(_guildId, records) { state.members = structuredClone(records); }
  };
  const classRosterRepository = {
    async replace(_guildId, members) { state.roster = structuredClone(members); }
  };
  const eventRepository = {
    async list() { return structuredClone(state.events); },
    async saveAll(_guildId, records) { state.events = structuredClone(records); }
  };
  const attendanceRepository = {
    async list() { return structuredClone(state.attendance); },
    async saveAll(_guildId, records) { state.attendance = structuredClone(records); }
  };
  const permissionService = new PermissionService();
  const writeQueue = new WriteQueue();
  const classRegistry = new ClassRegistry();
  const member = {
    id: "user-1",
    user: { username: "player", tag: "player#0001" },
    roles: { cache: { has: roleId => roleId === "players" } },
    permissions: { has: () => false }
  };
  const admin = {
    ...member,
    id: "admin-1",
    roles: { cache: { has: roleId => roleId === "admins" } }
  };
  const registrationService = new RegistrationService({
    memberRepository, classRosterRepository, classRegistry, permissionService, writeQueue
  });

  const eventService = new EventService({
    eventRepository, attendanceRepository, permissionService, writeQueue
  });
  const attendanceService = new AttendanceService({
    attendanceRepository, eventRepository, memberRepository, permissionService, writeQueue, classRegistry
  });
  return {
    state, member, admin, permissionService, classRegistry,
    memberRepository, eventRepository, attendanceRepository, classRosterRepository,
    registrationService, eventService, attendanceService
  };
}

test("validates character names and configured classes", () => {
  const registry = new ClassRegistry();
  assert.equal(validateCharacterName("  Nguyệt  "), "Nguyệt");
  assert.throws(() => validateCharacterName("  "), ApplicationError);
  assert.throws(() => validateCharacterName("x".repeat(33)), ApplicationError);
  assert.equal(validateClassName("Toái Mộng", registry), "Toái Mộng");
  assert.throws(() => validateClassName("Không tồn tại", registry), ApplicationError);
  assert.equal(registry.find("Long Ngâm").emoji, "<:longngam:1569183827555786842>");
});

test("registers once per Discord user and updates name/class on re-registration", async () => {
  const h = createHarness();
  const first = await h.registrationService.register({
    guildId: "guild", guildConfig: { roleId: "players" }, member: h.member,
    characterName: "Nhân vật A", className: "Thiết Y"
  });
  const updated = await h.registrationService.register({
    guildId: "guild", guildConfig: { roleId: "players" }, member: h.member,
    characterName: "Nhân vật B", className: "Toái Mộng"
  });
  assert.equal(first.userId, updated.userId);
  assert.equal(updated.characterName, "Nhân vật B");
  assert.equal(h.state.members.length, 1);
  assert.equal((await h.registrationService.getProfile("guild", h.member.id)).className, "Toái Mộng");
  assert.equal(updated.affiliation, "guild");
  const guest = await h.registrationService.register({
    guildId: "guild", guildConfig: { roleId: "players" }, member: h.member,
    characterName: "Nhân vật B", className: "Toái Mộng", affiliation: "guest"
  });
  assert.equal(guest.affiliation, "guest");
});

test("denies registration when member lacks the configured role", async () => {
  const h = createHarness();
  const unauthorized = { ...h.member, roles: { cache: { has: () => false } } };
  await assert.rejects(h.registrationService.register({
    guildId: "guild", guildConfig: { roleId: "players" }, member: unauthorized,
    characterName: "Nhân vật", className: "Thiết Y"
  }), error => error.code === "FORBIDDEN");
  assert.equal(h.state.members.length, 0);
});

test("recognizes Discord Manage Guild and Administrator permission bitfields", () => {
  const permissions = new PermissionService();
  assert.equal(permissions.isAdmin({ permissions: "32" }), true);
  assert.equal(permissions.isAdmin({ permissions: "8" }), true);
  assert.equal(permissions.isAdmin({ permissions: "0" }), false);
  const roleAdmin = { roles: { cache: { has: roleId => roleId === "guild-a-admins" } } };
  assert.equal(permissions.isAdmin(roleAdmin, { adminRoleId: "guild-a-admins" }), true);
  assert.equal(permissions.isAdmin(roleAdmin, { adminRoleId: "guild-b-admins" }), false);
  const memberWithSecondRole = { roles: { cache: { has: roleId => roleId === "scrim-guests" } } };
  assert.doesNotThrow(() => permissions.assertParticipant(memberWithSecondRole, { roleIds: ["players", "scrim-guests"] }));
  assert.throws(
    () => permissions.assertParticipant(memberWithSecondRole, { roleIds: ["players", "other"] }),
    error => error.code === "FORBIDDEN"
  );
});

test("creates several open events and edits, closes, or deletes by exact name", async () => {
  const h = createHarness();
  const guildConfig = { adminRoleId: "admins" };
  const event = await h.eventService.create({
    guildId: "guild", guildConfig, member: h.admin,
    name: "Raid", scheduledAt: "20:00 2026-10-20", dkp: "10", channelId: "channel"
  });
  const second = await h.eventService.create({
    guildId: "guild", guildConfig, member: h.admin,
    name: "Scrim", scheduledAt: "21:00", dkp: "", channelId: "channel"
  });
  assert.equal(second.status, "OPEN");
  assert.equal((await h.eventService.listOpen("guild")).length, 2);
  await assert.rejects(h.eventService.create({
    guildId: "guild", guildConfig, member: h.admin,
    name: "Raid", scheduledAt: "22:00", dkp: "", channelId: "channel"
  }), error => error.code === "DUPLICATE_EVENT_NAME");
  const edited = await h.eventService.edit({
    guildId: "guild", guildConfig, member: h.admin, name: "Raid",
    changes: { name: undefined, scheduledAt: undefined, dkp: "20" }
  });
  assert.equal(edited.name, "Raid");
  assert.equal(edited.scheduledAt, "20:00 2026-10-20");
  assert.equal(edited.dkp, "20");
  const editedTime = await h.eventService.edit({
    guildId: "guild", guildConfig, member: h.admin, name: "Raid",
    changes: { name: undefined, scheduledAt: "20:30 2026-10-20", dkp: undefined }
  });
  assert.equal(editedTime.scheduledAt, "20:30 2026-10-20");
  assert.equal(editedTime.dkp, "20");
  await assert.rejects(h.eventService.close({
    guildId: "guild", guildConfig, member: h.admin, name: "Sai tên"
  }), error => error.code === "EVENT_NOT_FOUND");
  const closed = await h.eventService.close({
    guildId: "guild", guildConfig, member: h.admin, name: "Raid"
  });
  assert.equal(closed.status, "CLOSED");
  await assert.rejects(h.eventService.edit({
    guildId: "guild", guildConfig, member: h.admin, name: "Raid", changes: { dkp: "30" }
  }), error => error.code === "EVENT_CLOSED");
  await assert.rejects(h.eventService.close({
    guildId: "guild", guildConfig, member: h.admin, name: "Raid"
  }), error => error.code === "EVENT_NOT_OPEN");
  h.state.attendance.push({ eventId: event.eventId, userId: "user-1", status: "Có mặt" });
  h.state.attendance.push({ eventId: second.eventId, userId: "user-1", status: "Có mặt" });
  const removed = await h.eventService.remove({
    guildId: "guild", guildConfig, member: h.admin, name: "Scrim"
  });
  assert.equal(removed.eventId, second.eventId);
  assert.equal(h.state.events.length, 1);
  assert.deepEqual(h.state.attendance.map(record => record.eventId), [event.eventId]);
});

test("records and updates one attendance status per event and user", async () => {
  const h = createHarness();
  await h.registrationService.register({
    guildId: "guild", guildConfig: { roleId: "players" }, member: h.member,
    characterName: "Nhân vật A", className: "Thiết Y"
  });
  const event = await h.eventService.create({
    guildId: "guild", guildConfig: { adminRoleId: "admins" }, member: h.admin,
    name: "Raid", scheduledAt: "Tối nay", dkp: "", channelId: "channel"
  });
  const signup = await h.attendanceService.registerForEvent({
    guildId: "guild", guildConfig: { roleId: "players" }, member: h.member, eventId: event.eventId
  });
  assert.equal(signup.record.status, ATTENDANCE_STATUS.PENDING);
  assert.equal(signup.alreadyRegistered, false);
  const repeatedSignup = await h.attendanceService.registerForEvent({
    guildId: "guild", guildConfig: { roleId: "players" }, member: h.member, eventId: event.eventId
  });
  assert.equal(repeatedSignup.alreadyRegistered, true);
  assert.equal(h.state.attendance.length, 1);
  const first = await h.attendanceService.mark({
    guildId: "guild", guildConfig: { roleId: "players" }, member: h.member,
    eventId: event.eventId, status: ATTENDANCE_STATUS.PRESENT
  });
  const updated = await h.attendanceService.mark({
    guildId: "guild", guildConfig: { roleId: "players" }, member: h.member,
    eventId: event.eventId, status: ATTENDANCE_STATUS.LATE
  });
  assert.equal(first.record.status, ATTENDANCE_STATUS.PRESENT);
  assert.equal(updated.record.status, ATTENDANCE_STATUS.LATE);
  assert.equal(h.state.attendance.length, 1);
  await h.eventService.close({
    guildId: "guild", guildConfig: { adminRoleId: "admins" }, member: h.admin, name: "Raid"
  });
  assert.equal((await h.attendanceService.listForEvent("guild", event.eventId))[0].status, ATTENDANCE_STATUS.LATE);
  const closedVotes = await h.attendanceService.listClosedByName("guild", "Raid");
  assert.equal(closedVotes.records[0].status, ATTENDANCE_STATUS.LATE);
  const nextEvent = await h.eventService.create({
    guildId: "guild", guildConfig: { adminRoleId: "admins" }, member: h.admin,
    name: "Raid mới", scheduledAt: "Tối mai", dkp: "", channelId: "channel"
  });
  assert.deepEqual(await h.attendanceService.listForEvent("guild", nextEvent.eventId), []);
  await assert.rejects(
    h.attendanceService.listClosedByName("guild", "Raid mới"),
    error => error.code === "EVENT_NOT_CLOSED"
  );
});

test("marks attendance without a separate event signup, and rejects closed events", async () => {
  const h = createHarness();
  await h.registrationService.register({
    guildId: "guild", guildConfig: { roleId: "players" }, member: h.member,
    characterName: "Nhân vật A", className: "Thiết Y"
  });
  const event = await h.eventService.create({
    guildId: "guild", guildConfig: { adminRoleId: "admins" }, member: h.admin,
    name: "Raid", scheduledAt: "Tối nay", dkp: "", channelId: "channel"
  });
  const marked = await h.attendanceService.mark({
    guildId: "guild", guildConfig: { roleId: "players" }, member: h.member,
    eventId: event.eventId, status: ATTENDANCE_STATUS.ABSENT
  });
  assert.equal(marked.record.status, ATTENDANCE_STATUS.ABSENT);
  assert.equal(h.state.attendance.length, 1);
  await h.eventService.close({
    guildId: "guild", guildConfig: { adminRoleId: "admins" }, member: h.admin, name: "Raid"
  });
  await assert.rejects(h.attendanceService.mark({
    guildId: "guild", guildConfig: { roleId: "players" }, member: h.member,
    eventId: event.eventId, status: ATTENDANCE_STATUS.PRESENT
  }), error => error.code === "EVENT_CLOSED");
});

test("requires a character profile before registering for an event", async () => {
  const h = createHarness();
  const event = await h.eventService.create({
    guildId: "guild", guildConfig: { adminRoleId: "admins" }, member: h.admin,
    name: "Raid", scheduledAt: "Tối nay", dkp: "", channelId: "channel"
  });
  await assert.rejects(h.attendanceService.registerForEvent({
    guildId: "guild", guildConfig: { roleId: "players" }, member: h.member, eventId: event.eventId
  }), error => error.code === "MEMBER_NOT_REGISTERED");
  assert.equal(h.state.attendance.length, 0);
});

test("serializes writes and continues after a failed operation", async () => {
  const queue = new WriteQueue();
  const order = [];
  const failure = queue.run("guild", async () => {
    order.push("first");
    throw new Error("expected failure");
  });
  const following = queue.run("guild", async () => order.push("second"));
  await assert.rejects(failure, /expected failure/);
  await following;
  assert.deepEqual(order, ["first", "second"]);
});

test("JSON repositories persist records and isolate data by guild", async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "discord-attendance-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, "guild-data.json");
  const store = new JsonGuildDataStore(filePath);
  const members = new JsonGuildTableRepository({ store, collection: "members" });
  const events = new JsonGuildTableRepository({ store, collection: "events" });
  const roster = new JsonGuildClassRosterRepository({ store });

  await members.saveAll("guild-a", [{ userId: "user-a", characterName: "A" }]);
  await events.saveAll("guild-b", [{ eventId: "event-b", guildId: "guild-b" }]);
  await roster.replace("guild-a", [{ userId: "user-a", className: "Thiết Y" }]);

  const restartedStore = new JsonGuildDataStore(filePath);
  assert.deepEqual(await new JsonGuildTableRepository({
    store: restartedStore, collection: "members"
  }).list("guild-a"), [{ userId: "user-a", characterName: "A" }]);
  assert.deepEqual(await new JsonGuildTableRepository({
    store: restartedStore, collection: "members"
  }).list("guild-b"), []);
  assert.deepEqual(await new JsonGuildTableRepository({
    store: restartedStore, collection: "events"
  }).list("guild-b"), [{ eventId: "event-b", guildId: "guild-b" }]);
  assert.deepEqual(await restartedStore.list("guild-a", "classRoster"), [
    { userId: "user-a", className: "Thiết Y" }
  ]);
});

test("guild configuration persists multiple roles, legacy configs, and channels independently", async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "discord-config-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, "configs.json");
  const configRepository = new JsonGuildConfigRepository(filePath);
  configRepository.save("guild-a", {
    roleIds: ["players-a", "scrim-a"], adminRoleId: "admins-a", channelId: "channel-a"
  });
  configRepository.save("guild-b", {
    roleId: "players-b", adminRoleId: "admins-b", channelId: "channel-b"
  });

  const restartedRepository = new JsonGuildConfigRepository(filePath);
  assert.deepEqual(restartedRepository.get("guild-a"), {
    roleId: "players-a", roleIds: ["players-a", "scrim-a"], adminRoleId: "admins-a", channelId: "channel-a"
  });
  assert.deepEqual(restartedRepository.get("guild-b"), {
    roleId: "players-b", roleIds: ["players-b"], adminRoleId: "admins-b", channelId: "channel-b"
  });
});

test("setup command supports replacing, adding, and removing multiple participant roles", async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "discord-setup-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const configRepository = new JsonGuildConfigRepository(path.join(directory, "configs.json"));
  const h = createHarness();
  const adapter = new DiscordInteractionAdapter({
    client: { on() {} },
    configRepository,
    classRegistry: h.classRegistry,
    permissionService: h.permissionService,
    registrationService: { async refreshClassRoster() { return 0; } },
    eventService: { async listOpen() { return []; } },
    attendanceService: h.attendanceService,
    discordMessageService: {}
  });

  const guildManager = { ...h.admin, permissions: { has: perm => perm === "ManageGuild" } };

  const runSetup = async ({ roles = {}, mode = null, channel = null, adminRole = null }) => {
    let reply = null;
    await adapter.handle({
      inGuild: () => true,
      isAutocomplete: () => false,
      isChatInputCommand: () => true,
      commandName: "setup",
      guildId: "guild",
      channel: { id: "default-channel" },
      member: guildManager,
      options: {
        getRole: name => (roles[name] ? { id: roles[name] } : (name === "admin_role" && adminRole ? { id: adminRole } : null)),
        getString: name => (name === "mode" ? mode : null),
        getChannel: name => (name === "channel" && channel ? { id: channel } : null)
      },
      async deferReply() {},
      async editReply(payload) { reply = payload; }
    });
    return reply;
  };

  const firstReply = await runSetup({
    roles: { role: "role-1", role_2: "role-2" },
    channel: "board-channel",
    adminRole: "admins"
  });
  assert.deepEqual(configRepository.get("guild").roleIds, ["role-1", "role-2"]);
  assert.match(firstReply.content, /Role thành viên \(2\): <@&role-1>, <@&role-2>/);

  await runSetup({ roles: { role: "role-3", role_2: "role-1" }, mode: "add" });
  assert.deepEqual(configRepository.get("guild").roleIds, ["role-1", "role-2", "role-3"]);
  assert.equal(configRepository.get("guild").channelId, "board-channel");

  await runSetup({ roles: { role: "role-2" }, mode: "remove" });
  assert.deepEqual(configRepository.get("guild").roleIds, ["role-1", "role-3"]);

  await assert.rejects(
    runSetup({ roles: { role: "role-1", role_2: "role-3" }, mode: "remove" }),
    error => error.code === "INVALID_ROLE_CONFIG"
  );
});

test("event name autocomplete suggests events that contain the typed text", async () => {
  const adapter = new DiscordInteractionAdapter({
    client: { on() {} },
    configRepository: {},
    classRegistry: new ClassRegistry(),
    permissionService: {},
    registrationService: {},
    eventService: {
      async list() {
        return [
          { name: "Scrim 29/10", status: "OPEN" },
          { name: "Bang chiến 3/10", status: "CLOSED" },
          { name: "Raid", status: "OPEN" }
        ];
      }
    },
    attendanceService: {},
    discordMessageService: {}
  });
  let choices = null;
  await adapter.handle({
    inGuild: () => true,
    isAutocomplete: () => true,
    guildId: "guild",
    options: { getFocused: () => ({ name: "name", value: "scr" }) },
    async respond(payload) { choices = payload; }
  });
  assert.deepEqual(choices, [{ name: "Scrim 29/10 · Đang mở", value: "Scrim 29/10" }]);

  choices = null;
  await adapter.handle({
    inGuild: () => true,
    isAutocomplete: () => true,
    commandName: "event-close",
    guildId: "guild",
    options: { getFocused: () => ({ name: "name", value: "" }) },
    async respond(payload) { choices = payload; }
  });
  assert.deepEqual(choices.map(choice => choice.value), ["Scrim 29/10", "Raid"]);

  choices = null;
  await adapter.handle({
    inGuild: () => true,
    isAutocomplete: () => true,
    commandName: "event-edit",
    guildId: "guild",
    options: { getFocused: () => ({ name: "name", value: "" }) },
    async respond(payload) { choices = payload; }
  });
  assert.deepEqual(choices.map(choice => choice.value), ["Scrim 29/10", "Raid"]);

  choices = null;
  await adapter.handle({
    inGuild: () => true,
    isAutocomplete: () => true,
    commandName: "event-votes",
    guildId: "guild",
    options: { getFocused: () => ({ name: "name", value: "" }) },
    async respond(payload) { choices = payload; }
  });
  assert.deepEqual(choices, [{ name: "Bang chiến 3/10 · Đã đóng", value: "Bang chiến 3/10" }]);
});

test("registration modal asks for name and class together", () => {
  const classRegistry = new ClassRegistry();
  const adapter = new DiscordInteractionAdapter({
    client: { on() {} },
    configRepository: {},
    classRegistry,
    permissionService: {},
    registrationService: {},
    eventService: {},
    attendanceService: {},
    discordMessageService: {}
  });
  const created = adapter.createRegistrationModal(null).toJSON();
  assert.equal(created.title, "Đăng ký nhân vật");
  assert.equal(created.custom_id, "registration:profile");
  const nameLabel = created.components.find(component => component.label === "Tên nhân vật");
  const classLabel = created.components.find(component => component.label === "Phái");
  const groupLabel = created.components.find(component => component.label === "Bạn là");
  assert.equal(nameLabel.component.custom_id, "character_name");
  assert.equal(nameLabel.component.placeholder, "Ví dụ: xThamLy");
  assert.equal(nameLabel.component.value, undefined);
  assert.equal(classLabel.component.required, true);
  assert.equal(classLabel.component.options.length, classRegistry.list().length);
  assert.equal(classLabel.component.options.some(option => option.default), false);
  assert.deepEqual(groupLabel.component.options.map(option => option.value), ["guild", "guest"]);
  assert.equal(groupLabel.component.options.some(option => option.default), false);

  const updated = adapter.createRegistrationModal(
    { characterName: "xThamLy", className: "Cửu Linh" },
    "registration:mark:4bc8f8ba-a027-4e8f-b169-97ccad6b3fc8:present"
  ).toJSON();
  assert.equal(updated.title, "Cập nhật nhân vật");
  assert.equal(updated.custom_id, "registration:mark:4bc8f8ba-a027-4e8f-b169-97ccad6b3fc8:present");
  const filledName = updated.components.find(component => component.label === "Tên nhân vật");
  const filledClass = updated.components.find(component => component.label === "Phái");
  const filledGroup = updated.components.find(component => component.label === "Bạn là");
  assert.equal(filledName.component.value, "xThamLy");
  assert.equal(filledClass.component.options.find(option => option.default).label, "Cửu Linh");
  assert.equal(filledGroup.component.options.find(option => option.default).value, "guild");
  assert.equal(adapter.parseRegistrationCustomId(updated.custom_id).code, "present");
});

test("attendance board includes each class, attendance controls and registration button", () => {
  const classRegistry = new ClassRegistry();
  const builder = new AttendanceEmbedBuilder({ classRegistry });
  const payload = builder.build({
    event: {
      eventId: "4bc8f8ba-a027-4e8f-b169-97ccad6b3fc8",
      name: "Raid",
      scheduledAt: "20:00",
      dkp: "10",
      status: "OPEN"
    },
    members: [
      { userId: "u1", characterName: "Nhân vật", className: "Thiết Y" },
      { userId: "u2", characterName: "Chưa tham gia", className: "Thiết Y", affiliation: "guest" }
    ],
    attendanceRecords: [
      { userId: "u1", status: ATTENDANCE_STATUS.PENDING }
    ]
  });
  assert.equal(payload.embeds.length, 1);
  assert.equal(payload.embeds[0].data.fields.length, classRegistry.list().length);
  assert.match(payload.embeds[0].data.description, /Đăng ký sự kiện:\*\* 1 \/ 2/u);
  assert.match(payload.embeds[0].data.description, /<:revenant:1579377912505831548> \*\*Revenant:\*\* 1 · 👤 \*\*Khách Scrim:\*\* 0/u);
  assert.doesNotMatch(payload.embeds[0].data.description, /Chưa đăng ký sự kiện/u);
  assert.match(payload.embeds[0].data.fields[0].name, /Thiết Y · 1/u);
  const classField = payload.embeds[0].data.fields[0];
  assert.match(classField.value, /⌛ <:revenant:1579377912505831548> Nhân vật/u);
  assert.doesNotMatch(classField.value, /Khách/u);
  assert.match(payload.embeds[0].data.footer.text, /Chưa xác nhận: 1 · Chưa đăng ký: 1 · ID 4bc8f8ba$/u);
  assert.equal(payload.components.length, 2);
  assert.equal(payload.components[0].components.length, 3);
  assert.equal(payload.components[1].components.length, 3);
  assert.equal(payload.components[1].components[0].data.custom_id, "registration:start");
  assert.equal(payload.components[1].components[1].data.custom_id, "proxy:start:4bc8f8ba-a027-4e8f-b169-97ccad6b3fc8");
  assert.equal(payload.components[1].components[2].data.custom_id, "proxy:remove:4bc8f8ba-a027-4e8f-b169-97ccad6b3fc8");
});

test("attendance board sorts class fields descending by registered count", () => {
  const builder = new AttendanceEmbedBuilder({ classRegistry: new ClassRegistry() });
  const members = [
    { userId: "u1", characterName: "A1", className: "Long Ngâm" },
    { userId: "u2", characterName: "A2", className: "Long Ngâm" },
    { userId: "u3", characterName: "A3", className: "Long Ngâm" },
    { userId: "u4", characterName: "B1", className: "Tố Vấn" },
    { userId: "u5", characterName: "B2", className: "Tố Vấn" },
    { userId: "u6", characterName: "C1", className: "Toái Mộng" }
  ];
  const payload = builder.build({
    event: {
      eventId: "4bc8f8ba-a027-4e8f-b169-97ccad6b3fc8",
      name: "Raid",
      scheduledAt: "20:00",
      dkp: "10",
      status: "OPEN"
    },
    members,
    attendanceRecords: members.map(member => ({ userId: member.userId, status: ATTENDANCE_STATUS.PRESENT }))
  });
  assert.deepEqual(
    payload.embeds[0].data.fields.slice(0, 4).map(field => field.name.replace(/^<[^>]+>\s*/u, "")),
    ["Long Ngâm · 3", "Tố Vấn · 2", "Toái Mộng · 1", "Thiết Y · 0"]
  );
});

test("attendance board lists every registered member in a class", () => {
  const builder = new AttendanceEmbedBuilder({ classRegistry: new ClassRegistry() });
  const members = Array.from({ length: 14 }, (_, index) => ({
    userId: `u${index}`,
    characterName: `Nhân vật ${index + 1}`,
    className: "Tố Vấn"
  }));
  const payload = builder.build({
    event: {
      eventId: "4bc8f8ba-a027-4e8f-b169-97ccad6b3fc8",
      name: "Raid",
      scheduledAt: "20:00",
      dkp: "10",
      status: "OPEN"
    },
    members,
    attendanceRecords: members.map(member => ({ userId: member.userId, status: ATTENDANCE_STATUS.PRESENT }))
  });
  const classFields = payload.embeds[0].data.fields.filter(field => String(field.name).includes("Tố Vấn"));
  const listed = classFields.map(field => field.value).join("\n");
  assert.equal(classFields.length, 1);
  assert.match(classFields[0].name, /Tố Vấn · 14/u);
  for (const member of members) assert.match(listed, new RegExp(member.characterName, "u"));
  assert.doesNotMatch(listed, /người nữa/u);
});

test("Discord message service recovers a persisted event board without sending a duplicate", async () => {
  const eventId = "4bc8f8ba-a027-4e8f-b169-97ccad6b3fc8";
  let edited = false;
  let sent = false;
  let savedMessageId = "";
  const priorMessage = {
    id: "existing-message",
    author: { id: "bot-user" },
    embeds: [{ footer: { text: `✅ Có mặt: 0 · ID ${eventId.slice(0, 8)}` } }],
    async edit() { edited = true; }
  };
  const channel = {
    guildId: "guild",
    isTextBased: () => true,
    messages: { async fetch() { return [priorMessage]; } },
    async send() { sent = true; return priorMessage; }
  };
  const event = {
    eventId, name: "Raid", scheduledAt: "20:00", dkp: "10",
    status: "OPEN", guildId: "guild", channelId: "channel", messageId: ""
  };
  const service = new DiscordMessageService({
    client: { user: { id: "bot-user" }, channels: { async fetch() { return channel; } } },
    eventService: { async setMessageId(_guildId, _eventId, messageId) { savedMessageId = messageId; } },
    eventRepository: { async list() { return [event]; } },
    attendanceService: { async listForEvent() { return []; } },
    memberRepository: { async list() { return []; } },
    embedBuilder: new AttendanceEmbedBuilder({ classRegistry: new ClassRegistry() })
  });
  await service.syncEvent("guild", eventId);
  assert.equal(edited, true);
  assert.equal(sent, false);
  assert.equal(savedMessageId, "existing-message");
  await assert.rejects(service.syncEvent("another-guild", eventId), error => error.code === "GUILD_MISMATCH");
});

test("event-votes returns a complete vote board embed payload for a closed event", async () => {
  const h = createHarness();
  const guildConfig = { roleId: "players", adminRoleId: "admins" };
  await h.registrationService.register({
    guildId: "guild", guildConfig, member: h.member,
    characterName: "An", className: "Toái Mộng", affiliation: "guild"
  });
  const event = await h.eventService.create({
    guildId: "guild", guildConfig, member: h.admin,
    name: "Bang chiến", scheduledAt: "20:00", dkp: "15", channelId: "channel"
  });
  await h.attendanceService.mark({
    guildId: "guild", guildConfig, member: h.member,
    eventId: event.eventId, status: ATTENDANCE_STATUS.PRESENT
  });
  await h.eventService.close({
    guildId: "guild", guildConfig, member: h.admin, name: "Bang chiến"
  });

  const adapter = new DiscordInteractionAdapter({
    client: { on() {} },
    configRepository: { get: () => guildConfig },
    classRegistry: h.classRegistry,
    permissionService: h.permissionService,
    registrationService: h.registrationService,
    eventService: h.eventService,
    attendanceService: h.attendanceService,
    discordMessageService: {}
  });

  let replyPayload = null;
  await adapter.handle({
    inGuild: () => true,
    isAutocomplete: () => false,
    isChatInputCommand: () => true,
    commandName: "event-votes",
    guildId: "guild",
    member: h.admin,
    options: { getString: name => (name === "name" ? "Bang chiến" : null) },
    async deferReply() {},
    async editReply(payload) { replyPayload = payload; }
  });

  assert.equal(replyPayload.embeds.length, 1);
  assert.equal(replyPayload.embeds[0].data.title, "Bang chiến");
  assert.match(replyPayload.embeds[0].data.description, /<:revenant:1579377912505831548> \*\*Revenant:\*\* 1 · 👤 \*\*Khách Scrim:\*\* 0/u);
  assert.match(replyPayload.embeds[0].data.description, /Trạng thái sự kiện:\*\* ĐÃ ĐÓNG/u);
  const classField = replyPayload.embeds[0].data.fields.find(field => String(field.name).includes("Toái Mộng"));
  assert.match(classField.value, /✅ <:revenant:1579377912505831548> An/u);
  assert.match(replyPayload.embeds[0].data.footer.text, /✅ Có mặt: 1/u);
});

test("proxy vote flow supports adding, displaying guild/guest markers, updating, and removing by selection", async () => {
  const h = createHarness();
  const guildConfig = { roleIds: ["players"], adminRoleId: "admins" };
  await h.registrationService.register({
    guildId: "guild", guildConfig, member: h.member,
    characterName: "An", className: "Toái Mộng", affiliation: "guild"
  });
  const event = await h.eventService.create({
    guildId: "guild", guildConfig, member: h.admin,
    name: "Scrim Tối", scheduledAt: "20:00", dkp: "10", channelId: "channel"
  });
  await h.attendanceService.mark({
    guildId: "guild", guildConfig, member: h.member,
    eventId: event.eventId, status: ATTENDANCE_STATUS.PRESENT
  });

  let syncedCount = 0;
  const adapter = new DiscordInteractionAdapter({
    client: { on() {} },
    configRepository: { get: () => guildConfig },
    classRegistry: h.classRegistry,
    permissionService: h.permissionService,
    registrationService: h.registrationService,
    eventService: h.eventService,
    attendanceService: h.attendanceService,
    discordMessageService: { async syncEvent() { syncedCount += 1; } }
  });

  // 1. Clicking Vote Phụ opens modal with 4 components
  let shownModal = null;
  await adapter.handle({
    inGuild: () => true,
    isAutocomplete: () => false,
    isChatInputCommand: () => false,
    isModalSubmit: () => false,
    isStringSelectMenu: () => false,
    isButton: () => true,
    customId: `proxy:start:${event.eventId}`,
    guildId: "guild",
    member: h.member,
    async showModal(modal) { shownModal = modal.toJSON(); }
  });
  assert.equal(shownModal.custom_id, `proxy:submit:${event.eventId}`);
  assert.equal(shownModal.components.filter(c => c.type === 18).length, 4);

  // 2. Submitting modal adds proxy guest without touching caller's vote or member list
  let modalReply = null;
  await adapter.handle({
    inGuild: () => true,
    isAutocomplete: () => false,
    isChatInputCommand: () => false,
    isModalSubmit: () => true,
    customId: `proxy:submit:${event.eventId}`,
    guildId: "guild",
    member: h.member,
    fields: {
      getTextInputValue: id => (id === "character_name" ? "Khách A" : ""),
      getStringSelectValues: id => ({
        class_name: ["Tố Vấn"],
        affiliation: ["guest"],
        status: [ATTENDANCE_STATUS.LATE]
      }[id])
    },
    async deferReply() {},
    async editReply(payload) { modalReply = payload; }
  });
  assert.match(modalReply.content, /Khách A/);
  assert.equal(syncedCount, 1);
  assert.equal(h.state.members.length, 1);
  assert.equal(h.state.attendance.length, 2);

  // Also add a proxy guild member
  await h.attendanceService.markProxy({
    guildId: "guild", guildConfig, member: h.member, eventId: event.eventId,
    characterName: "Bang B", className: "Thiết Y", affiliation: "guild", status: ATTENDANCE_STATUS.PRESENT
  });

  // Duplicate direct voter name is rejected
  await assert.rejects(
    h.attendanceService.markProxy({
      guildId: "guild", guildConfig, member: h.member, eventId: event.eventId,
      characterName: "An", className: "Toái Mộng", affiliation: "guild", status: ATTENDANCE_STATUS.PRESENT
    }),
    error => error.code === "DUPLICATE_CHARACTER_VOTE"
  );

  // Embed builder renders both guild icon and guest label cleanly
  const board = new AttendanceEmbedBuilder({ classRegistry: h.classRegistry }).build({
    event,
    members: h.state.members,
    attendanceRecords: h.state.attendance
  });
  assert.match(board.embeds[0].data.description, /Đăng ký sự kiện:\*\* 1 \/ 1 người \(\+2 vote phụ\)/u);
  assert.match(board.embeds[0].data.description, /<:revenant:1579377912505831548> \*\*Revenant:\*\* 2 · 👤 \*\*Khách Scrim:\*\* 1/u);
  assert.match(board.embeds[0].data.fields.find(f => f.name.includes("Tố Vấn")).value, /⏰ 👤 Khách A · Khách/u);
  assert.match(board.embeds[0].data.fields.find(f => f.name.includes("Thiết Y")).value, /✅ <:revenant:1579377912505831548> Bang B/u);

  // 3. Clicking Xóa Vote Phụ shows select menu of proxy-voted names
  let removePrompt = null;
  await adapter.handle({
    inGuild: () => true,
    isAutocomplete: () => false,
    isChatInputCommand: () => false,
    isModalSubmit: () => false,
    isStringSelectMenu: () => false,
    isButton: () => true,
    customId: `proxy:remove:${event.eventId}`,
    guildId: "guild",
    member: h.member,
    async deferReply() {},
    async editReply(payload) { removePrompt = payload; }
  });
  const selectData = removePrompt.components[0].components[0].toJSON();
  assert.equal(selectData.custom_id, `proxy:remove-select:${event.eventId}`);
  assert.deepEqual(selectData.options.map(o => o.label), ["Bang B", "Khách A"]);

  // 4. Selecting one name removes only that proxy vote
  const khachOption = selectData.options.find(o => o.label === "Khách A");
  let removeResult = null;
  await adapter.handle({
    inGuild: () => true,
    isAutocomplete: () => false,
    isChatInputCommand: () => false,
    isModalSubmit: () => false,
    isStringSelectMenu: () => true,
    customId: `proxy:remove-select:${event.eventId}`,
    guildId: "guild",
    member: h.member,
    values: [khachOption.value],
    async deferUpdate() {},
    async editReply(payload) { removeResult = payload; }
  });
  assert.match(removeResult.content, /Đã xóa phiếu vote phụ \*\*Khách A\*\*/);
  assert.deepEqual(h.state.attendance.map(r => r.characterName), ["An", "Bang B"]);
});
