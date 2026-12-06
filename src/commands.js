const {
  SlashCommandBuilder,
  ChannelType
} = require("discord.js");

const commands = [
  new SlashCommandBuilder()
    .setName("setup")
    .setDescription("Cấu hình các role và kênh điểm danh cho server")
    .addRoleOption(option => option.setName("role").setDescription("Role được đăng ký và điểm danh").setRequired(true))
    .addRoleOption(option => option.setName("role_2").setDescription("Role bổ sung 2 (không bắt buộc)"))
    .addRoleOption(option => option.setName("role_3").setDescription("Role bổ sung 3 (không bắt buộc)"))
    .addRoleOption(option => option.setName("role_4").setDescription("Role bổ sung 4 (không bắt buộc)"))
    .addRoleOption(option => option.setName("role_5").setDescription("Role bổ sung 5 (không bắt buộc)"))
    .addStringOption(option =>
      option
        .setName("mode")
        .setDescription("Cách cập nhật danh sách role (mặc định: thay thế)")
        .addChoices(
          { name: "Thay thế danh sách role", value: "replace" },
          { name: "Thêm vào danh sách hiện có", value: "add" },
          { name: "Gỡ khỏi danh sách hiện có", value: "remove" }
        )
    )
    .addChannelOption(option => option.setName("channel").setDescription("Kênh đăng bảng").addChannelTypes(ChannelType.GuildText))
    .addRoleOption(option => option.setName("admin_role").setDescription("Role quản trị bot (không bắt buộc)")),
  new SlashCommandBuilder()
    .setName("event-create")
    .setDescription("Tạo sự kiện điểm danh ở kênh hiện tại")
    .addStringOption(option => option.setName("name").setDescription("Tên sự kiện").setRequired(true).setMaxLength(100))
    .addStringOption(option => option.setName("time").setDescription("Ngày giờ, ví dụ: 2:24 AM 22/10/2026").setRequired(true).setMaxLength(100))
    .addStringOption(option => option.setName("dkp").setDescription("DKP hoặc ghi chú").setMaxLength(100)),
  new SlashCommandBuilder()
    .setName("event-edit")
    .setDescription("Sửa sự kiện đang mở theo đúng tên")
    .addStringOption(option => option.setName("name").setDescription("Tên sự kiện đang mở, gõ để gợi ý").setRequired(true).setAutocomplete(true).setMaxLength(100))
    .addStringOption(option => option.setName("new_name").setDescription("Tên mới").setMaxLength(100))
    .addStringOption(option => option.setName("time").setDescription("Ngày giờ, ví dụ: 2:24 AM 22/10/2026").setMaxLength(100))
    .addStringOption(option => option.setName("dkp").setDescription("DKP/ghi chú mới").setMaxLength(100)),
  new SlashCommandBuilder()
    .setName("event-close")
    .setDescription("Đóng sự kiện đang mở theo đúng tên, giữ lịch sử")
    .addStringOption(option => option.setName("name").setDescription("Tên sự kiện đang mở, gõ để gợi ý").setRequired(true).setAutocomplete(true).setMaxLength(100)),
  new SlashCommandBuilder()
    .setName("event-votes")
    .setDescription("Xem phiếu của một sự kiện đã đóng")
    .addStringOption(option => option.setName("name").setDescription("Tên sự kiện đã đóng, gõ để gợi ý").setRequired(true).setAutocomplete(true).setMaxLength(100)),
  new SlashCommandBuilder()
    .setName("event-delete")
    .setDescription("Xóa sự kiện theo đúng tên")
    .addStringOption(option => option.setName("name").setDescription("Tên sự kiện, gõ để gợi ý").setRequired(true).setAutocomplete(true).setMaxLength(100)),
  new SlashCommandBuilder()
    .setName("refresh")
    .setDescription("Khôi phục/cập nhật bảng điểm danh"),
  new SlashCommandBuilder().setName("register").setDescription("Đăng ký hoặc cập nhật nhân vật"),
  new SlashCommandBuilder()
    .setName("member-info")
    .setDescription("Xem hồ sơ đăng ký của một thành viên")
    .addUserOption(option => option.setName("member").setDescription("Thành viên (mặc định: bạn)")),
  new SlashCommandBuilder().setName("help").setDescription("Hướng dẫn sử dụng bot")
].map(command => command.toJSON());

module.exports = { commands };
