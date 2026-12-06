import "dotenv/config";
import { getPool } from "../src/lib/pg-client.js";

async function main() {
  const p = getPool();
  const r = await p.query(`
    select v.user_id, v.business_name, v.owner_name, v.whatsapp, u.phone as login_phone,
           (select count(*)::int from shop_products sp where sp.user_id = v.user_id) as products
    from vendors v
    join local_users u on u.id = v.user_id
    order by coalesce(v.updated_at, v.created_at) desc nulls last
    limit 20`);
  console.log("login vendors", JSON.stringify(r.rows, null, 2));
  const t = await p.query(`select phone from test_accounts where enabled order by phone limit 40`);
  console.log("test_accounts", t.rows.map((x) => x.phone));
  await p.end();
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
