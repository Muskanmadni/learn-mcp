// One-time setup: give the migration-created role LOGIN and a secret password.
// Run with CONNECTOR_PASSWORD and DATABASE_URL (owner connection string) in env.
// The password is never written to a file.
import { Client } from "pg";

if (!process.env.DATABASE_URL || !process.env.CONNECTOR_PASSWORD) {
  throw new Error("DATABASE_URL and CONNECTOR_PASSWORD are required.");
}
const client = new Client({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: true },
});
client.on("error", (error) => console.error("pg client error:", error.message));
await client.connect();
// ALTER ROLE is a utility statement and cannot take bind parameters, so use a
// validated hex-only password interpolated into the statement.
const password = process.env.CONNECTOR_PASSWORD;
if (!/^[0-9a-f]+$/.test(password)) {
  throw new Error("CONNECTOR_PASSWORD must be hex for safe interpolation.");
}
await client.query(`ALTER ROLE stockroom_connector LOGIN PASSWORD '${password}'`);
await client.end();
console.log("connector role can log in");
