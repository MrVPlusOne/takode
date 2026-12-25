/** Source of the message that tells a leader a machine's disk is filling up. */
export const DISK_SPACE_MESSAGE_SOURCE = { sessionId: "system:disk-space", sessionLabel: "Disk space" } as const;

/** First words of that message; its first line then says which machine and how much is left. */
export const DISK_SPACE_MESSAGE_TAG = "[Disk space]";
