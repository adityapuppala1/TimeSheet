/**
 * How a session was signed in to, as it stands in `Session.authMethod`. A key of a phone (services/device-keys/) can only be added with the password, and ends with it. So what holds for a
 * session with a password holds for one with such a key: a password somebody else set, a second step that is still to be set up, and who else could know the way in. For what an open
 * session is not enough, the password itself is asked for.
 */
export const DEVICE_KEY_METHOD = "DEVICE_KEY";
export const cameByPassword = (method: string | null | undefined): boolean => method === "PASSWORD" || method === DEVICE_KEY_METHOD;
