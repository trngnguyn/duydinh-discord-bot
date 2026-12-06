const path = require("node:path");
const { AtomicJsonFile } = require("../persistence/AtomicJsonFile");

function normalizeRoleIds(data) {
  const list = [];
  if (Array.isArray(data?.roleIds)) list.push(...data.roleIds);
  if (data?.roleId) list.push(data.roleId);
  return [...new Set(list.map(id => String(id || "").trim()).filter(Boolean))];
}

class JsonGuildConfigRepository {
  constructor(filePath = path.join(__dirname, "..", "..", "..", "data", "configs.json")) {
    this.file = new AtomicJsonFile(filePath);
  }

  get(guildId) {
    const configs = this.readAll();
    const raw = configs[String(guildId)];
    if (!raw) return null;
    const roleIds = normalizeRoleIds(raw);
    return {
      ...raw,
      roleId: roleIds[0] || "",
      roleIds
    };
  }

  save(guildId, data) {
    if (!guildId) throw new Error("guildId is required.");
    const configs = this.readAll();
    const previous = configs[String(guildId)] || {};
    const roleIds = data.roleIds !== undefined
      ? normalizeRoleIds({ roleIds: data.roleIds })
      : (data.roleId !== undefined ? normalizeRoleIds({ roleId: data.roleId }) : normalizeRoleIds(previous));
    const config = {
      channelId: data.channelId ?? previous.channelId ?? "",
      roleId: roleIds[0] || "",
      roleIds,
      adminRoleId: data.adminRoleId ?? previous.adminRoleId ?? ""
    };
    configs[String(guildId)] = config;
    this.file.writeObject(configs);
    return config;
  }

  readAll() {
    return this.file.readObject();
  }
}

module.exports = { JsonGuildConfigRepository };
