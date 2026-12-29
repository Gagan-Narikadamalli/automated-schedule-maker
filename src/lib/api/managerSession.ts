import {
  createHash,
  createHmac,
  timingSafeEqual,
  randomBytes,
} from "node:crypto";
export const MANAGER_COOKIE = "sos_scheduler_session";
const ttl = 12 * 60 * 60;
export function configuredManagerPassword() {
  const value = process.env.SCHEDULER_MANAGER_PASSWORD ?? "";
  return process.env.SCHEDULER_MANAGER_USERNAME?.trim() &&
    value.length >= 12 &&
    value.length <= 512
    ? value
    : "";
}
export function managerAccessRequired() {
  return true;
}
const hash = (value: string) => createHash("sha256").update(value).digest();
export function checkManagerPassword(value: string) {
  const password = configuredManagerPassword();
  return Boolean(password && timingSafeEqual(hash(password), hash(value)));
}
export function makeManagerSession(now = Date.now()) {
  const password = configuredManagerPassword();
  if (!password) throw new Error("Manager access must be configured.");
  const payload = `${Math.floor(now / 1000) + ttl}.${randomBytes(24).toString("hex")}`;
  return `${payload}.${createHmac("sha256", password).update(process.env.SCHEDULER_MANAGER_USERNAME!).update(payload).digest("hex")}`;
}
export function hasManagerSession(token: string | undefined, now = Date.now()) {
  const password = configuredManagerPassword();
  if (
    !password ||
    !token ||
    !/^\d{10}\.([a-f0-9]{48})\.([a-f0-9]{64})$/.test(token)
  )
    return false;
  const [expires, nonce, signature] = token.split(".");
  if (Number(expires) <= Math.floor(now / 1000)) return false;
  const expected = createHmac("sha256", password)
    .update(process.env.SCHEDULER_MANAGER_USERNAME!)
    .update(`${expires}.${nonce}`)
    .digest();
  return timingSafeEqual(expected, Buffer.from(signature, "hex"));
}
export const sessionMaxAge = ttl;
export function readerToken(expiry: number) {
  const secret = process.env.SCHEDULER_INTERN_PASSWORD || "";
  const name = process.env.SCHEDULER_INTERN_USERNAME?.trim();
  if (
    !name ||
    secret.length < 12 ||
    secret === configuredManagerPassword() ||
    !configuredManagerPassword()
  )
    return "";
  return (
    expiry +
    "." +
    createHmac("sha256", secret)
      .update(JSON.stringify(["read", name, expiry]))
      .digest("hex")
  );
}
export function validReader(token?: string) {
  if (!token || !/^\d{10}\.[a-f0-9]{64}$/.test(token)) return false;
  const expiry = Number(token.split(".")[0]);
  const expected = readerToken(expiry);
  return (
    expiry > Date.now() / 1000 &&
    !!expected &&
    timingSafeEqual(hash(token), hash(expected))
  );
}
export function readerLogin(username: unknown, password: unknown) {
  const token = readerToken(Math.floor(Date.now() / 1000) + ttl);
  return token &&
    username === process.env.SCHEDULER_INTERN_USERNAME?.trim() &&
    typeof password === "string" &&
    timingSafeEqual(
      hash(password),
      hash(process.env.SCHEDULER_INTERN_PASSWORD!),
    )
    ? token
    : "";
}
