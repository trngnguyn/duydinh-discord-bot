class AttendanceRecord {
  /** Creates the current status value for one event and player (member or proxy). */
  constructor({
    eventId,
    userId,
    discordUsername,
    characterName,
    className,
    affiliation,
    status,
    updatedAt,
    isProxy = false,
    submittedBy = ""
  }) {
    this.eventId = eventId;
    this.userId = userId;
    this.discordUsername = discordUsername;
    this.characterName = characterName;
    this.className = className;
    this.affiliation = affiliation;
    this.status = status;
    this.updatedAt = updatedAt;
    this.isProxy = Boolean(isProxy);
    this.submittedBy = submittedBy ? String(submittedBy) : "";
  }
}

module.exports = { AttendanceRecord };
