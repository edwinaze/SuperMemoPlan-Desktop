import { readFileSync } from "node:fs";
import argon2 from "argon2";

/** A server-local secret file avoids plaintext passwords in process arguments. */
export async function passwordHashFromFile(path: string | undefined) {
  if (!path) throw new Error("PASSWORD_FILE_REQUIRED");
  let password: string;
  try { password = readFileSync(path, "utf8").replace(/\r?\n$/, ""); }
  catch { throw new Error("PASSWORD_FILE_UNREADABLE"); }
  if (password.length < 16 || password.length > 1024 || /[\r\n\0]/.test(password)) throw new Error("PASSWORD_MUST_BE_16_TO_1024_CHARACTERS_ON_ONE_LINE");
  return argon2.hash(password, { type: argon2.argon2id });
}
