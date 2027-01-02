/** "Notification on Chrome on Android" for what was pressed on a notification (the server writes "notification: <device>"), null for the rest. */
export const pressedOn = (actorLabel: string | null | undefined): string | null => (actorLabel?.startsWith("notification: ") ? `Notification on ${actorLabel.slice("notification: ".length)}` : null);
