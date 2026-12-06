import "dotenv/config";
import { getPool } from "../src/lib/pg-client.js";

async function main() {
  const p = getPool();
  const r = await p.query(`
    select v.user_id, v.business_name, v.owner_name, v.whatsapp, v.is_online, v.lat, v.lng,
           u.phone as login_phone,
           (select count(*)::int from shop_products sp where sp.user_id = v.user_id) as products,
           (select count(*)::int from lead_notifications n where n.vendor_id = v.user_id) as offers,
           (select count(*)::int from shop_invoices i where i.vendor_id = v.user_id) as bills
    from vendors v
    left join local_users u on u.id = v.user_id
    order by coalesce(v.updated_at, v.created_at) desc nulls last
    limit 25
  `);
  console.log(JSON.stringify(r.rows, null, 2));
  await p.end();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
