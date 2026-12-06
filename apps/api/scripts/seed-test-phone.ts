/**
 * Ensure a phone can log in with OTP 1234 (test_accounts bypass).
 *   npx tsx scripts/seed-test-phone.ts 9000000991
 */
import "dotenv/config";
import pg from "pg";

async function main() {
  const phone = (process.argv[2] || "").replace(/\D/g, "");
  if (phone.length !== 10) {
    console.error("usage: npx tsx scripts/seed-test-phone.ts <10-digit-phone>");
    process.exit(1);
  }
  const url = (process.env.DATABASE_URL || "").replace(/[?&]sslmode=[^&]+/i, "").replace(/[?&]uselibpqcompat=[^&]+/i, "");
  const client = new pg.Client({
    connectionString: url,
    ssl: { rejectUnauthorized: false },
    connectionTimeoutMillis: 30_000,
  });
  await client.connect();
  try {
    await client.query(
      `insert into test_accounts (phone, otp_code, enabled) values ($1, '1234', true)
       on conflict (phone) do update set enabled = true, otp_code = '1234'`,
      [phone],
    );
    const u = await client.query(`select id, name from local_users where phone = $1`, [phone]);
    console.log("user", u.rows[0] ?? null);
    if (u.rows[0]) {
      const v = await client.query(`select id, business_name, onboarding_step from vendors where user_id = $1`, [u.rows[0].id]);
      console.log("vendors", v.rows);
    }
    const t = await client.query(`select phone, otp_code, enabled from test_accounts where phone = $1`, [phone]);
    console.log("test_account", t.rows[0]);
  } finally {
    await client.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
