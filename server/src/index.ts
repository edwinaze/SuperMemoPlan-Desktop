import { readFileSync, existsSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { Store } from "./db.js";
import { createApp } from "./app.js";
import { passwordHashFromFile } from "./admin.js";

const [command, value] = process.argv.slice(2);
if (command && !["--create-user", "--reset-password", "--revoke-all-sessions", "--backup", "--migrate"].includes(command)) throw new Error("UNKNOWN_COMMAND");
const dataDir = process.env.SYNC_DATA_DIR ?? "./data";
if (command === "--reset-password" || command === "--revoke-all-sessions") {
  // Never report successful containment against a newly created, empty database.
  if (!process.env.SYNC_DATA_DIR || !existsSync(join(dataDir, "sync.sqlite"))) throw new Error("EXPLICIT_EXISTING_SYNC_DATA_DIR_REQUIRED");
  if (!value) throw new Error("USERNAME_REQUIRED");
}
const store = new Store(dataDir);
if (command === "--create-user") {
  if (!value) throw new Error("USERNAME_REQUIRED");
  store.createUser(value, await passwordHashFromFile(process.env.SYNC_ADMIN_PASSWORD_FILE)); store.close(); console.log("Account created.");
} else if (command === "--reset-password") {
  store.resetPassword(value, await passwordHashFromFile(process.env.SYNC_ADMIN_PASSWORD_FILE)); store.close(); console.log("Password reset; all device sessions, refresh tokens and editing leases revoked. Plans preserved.");
} else if (command === "--revoke-all-sessions") {
  store.revokeAllSessions(value); store.close(); console.log("All device sessions, refresh tokens and editing leases revoked. Password unchanged; rotate it before reopening access.");
} else if (command === "--backup") {
  if (!value || existsSync(value)) throw new Error("Supply a new backup filename; existing files will not be overwritten.");
  await store.backup(value); store.close(); console.log("Consistent SQLite backup completed.");
} else if (command === "--migrate") { store.close(); console.log("Database schema is current."); }
else {
  const secret = process.env.JWT_SECRET_FILE ? readFileSync(process.env.JWT_SECRET_FILE, "utf8").trim() : process.env.JWT_SECRET;
  if (!secret && process.env.NODE_ENV === "production") throw new Error("JWT_SECRET_FILE is required.");
  const app = await createApp(store, secret ?? randomBytes(32).toString("hex"), true);
  const close = async () => { await app.close(); store.close(); };
  process.once("SIGTERM", () => void close()); process.once("SIGINT", () => void close());
  await app.listen({ host: process.env.HOST ?? "127.0.0.1", port: Number(process.env.PORT ?? 8787) });
}
