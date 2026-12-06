/**
 * SQL-only demo seed for a vendor login (1 short DB connection — safer on DO slot limits).
 *
 *   npx tsx scripts/seed-demo-vendor.ts 9599202558
 */
import "dotenv/config";
import pg from "pg";

const MARK = "demo-seed-v1";
const phoneArg = (process.argv[2] ?? process.env.SEED_PHONE ?? "").replace(/\D/g, "").slice(-10);
if (!phoneArg) {
  console.error("usage: npx tsx scripts/seed-demo-vendor.ts <10-digit-phone>");
  process.exit(1);
}

const url = (process.env.DATABASE_URL || "").replace(/[?&]sslmode=[^&]+/i, "").replace(/[?&]uselibpqcompat=[^&]+/i, "");
if (!url) throw new Error("DATABASE_URL missing");

const client = new pg.Client({
  connectionString: url,
  ssl: { rejectUnauthorized: false },
  connectionTimeoutMillis: 30_000,
});

async function ensureCustomer(name: string, phone: string, lat: number, lng: number) {
  const existing = await client.query(
    `select id from local_users where right(regexp_replace(coalesce(phone,''), '\\D', '', 'g'), 10) = $1 limit 1`,
    [phone],
  );
  let id = existing.rows[0]?.id as string | undefined;
  if (!id) {
    id = (
      await client.query(
        `insert into local_users (email, phone, password_hash, user_metadata, name)
         values ($1, $2, 'demo-seed', $3::jsonb, $4) returning id`,
        [`demo-${phone}@karoonline.in`, phone, JSON.stringify({ name, phone }), name],
      )
    ).rows[0].id as string;
  }
  const ex = await client.query(`select user_id from customers where user_id = $1`, [id]);
  if (!ex.rowCount) {
    await client.query(`insert into customers (user_id, name, phone, last_lat, last_lng) values ($1,$2,$3,$4,$5)`, [
      id,
      name,
      phone,
      lat,
      lng,
    ]);
  } else {
    await client.query(`update customers set name=$2, phone=$3, last_lat=$4, last_lng=$5 where user_id=$1`, [
      id,
      name,
      phone,
      lat,
      lng,
    ]);
  }
  await client.query(
    `insert into test_accounts (phone, otp_code, enabled) values ($1, '1234', true)
     on conflict (phone) do update set enabled = true, otp_code = '1234'`,
    [phone],
  );
  return id;
}

async function main() {
  await client.connect();
  const { rows } = await client.query(
    `select v.user_id, v.business_name, v.owner_name, v.whatsapp, v.lat, v.lng, u.phone
       from vendors v
       left join local_users u on u.id = v.user_id
      where right(regexp_replace(coalesce(v.whatsapp,''), '\\D', '', 'g'), 10) = $1
         or right(regexp_replace(coalesce(u.phone,''), '\\D', '', 'g'), 10) = $1
      limit 1`,
    [phoneArg],
  );
  if (!rows[0]) throw new Error(`No vendor for phone ${phoneArg}`);
  const v = rows[0];
  const vid = v.user_id as string;
  const lat = Number(v.lat) || 28.6139;
  const lng = Number(v.lng) || 77.209;
  console.log("Seeding", v.business_name, vid, phoneArg);

  await client.query(
    `update vendors set is_online = true, lat = coalesce(lat,$2), lng = coalesce(lng,$3),
            live_lat=$2, live_lng=$3, location_updated_at=now(), updated_at=now()
      where user_id=$1`,
    [vid, lat, lng],
  );

  // Digital shop
  await client.query(
    `insert into digital_shops (user_id, name, slug)
     select $1, $2, $3
      where not exists (select 1 from digital_shops where user_id = $1)`,
    [vid, v.business_name || "My Shop", `shop-${phoneArg}`],
  );

  // Categories
  const catNames = ["Grocery", "Dairy", "Snacks", "Personal care"];
  const cats: Record<string, string> = {};
  for (const name of catNames) {
    const hit = await client.query(`select id from shop_categories where user_id=$1 and lower(name)=lower($2) limit 1`, [vid, name]);
    if (hit.rows[0]) {
      cats[name] = hit.rows[0].id;
      continue;
    }
    const ins = await client.query(
      `insert into shop_categories (user_id, name) values ($1,$2) returning id`,
      [vid, name],
    );
    cats[name] = ins.rows[0].id;
  }

  const products = [
    ["Tata Salt 1kg", 28, 32, 48, "Grocery", "pc"],
    ["Aashirvaad Atta 5kg", 265, 295, 22, "Grocery", "bag"],
    ["Fortune Oil 1L", 145, 165, 30, "Grocery", "bot"],
    ["Amul Butter 100g", 58, 62, 40, "Dairy", "pc"],
    ["Amul Milk 500ml", 28, 30, 60, "Dairy", "pkt"],
    ["Mother Dairy Curd 400g", 35, 38, 25, "Dairy", "cup"],
    ["Lays Classic 52g", 20, 20, 80, "Snacks", "pc"],
    ["Parle-G 800g", 70, 80, 35, "Snacks", "pkt"],
    ["Maggi 4-pack", 56, 60, 2, "Snacks", "pc"],
    ["Colgate Strong 100g", 55, 62, 18, "Personal care", "pc"],
    ["Lifebuoy Soap 125g", 32, 36, 0, "Personal care", "pc"],
    ["Dettol Handwash 200ml", 99, 110, 14, "Personal care", "bot"],
  ] as const;

  const productIds: { id: string; name: string; price: number }[] = [];
  for (const [name, price, mrp, stock, cat, unit] of products) {
    const hit = await client.query(`select id, name, price from shop_products where user_id=$1 and lower(name)=lower($2) limit 1`, [
      vid,
      name,
    ]);
    if (hit.rows[0]) {
      productIds.push({ id: hit.rows[0].id, name: hit.rows[0].name, price: Number(hit.rows[0].price) });
      continue;
    }
    const ins = await client.query(
      `insert into shop_products
         (user_id, name, price, mrp, stock, unit, category_id, gst_percent, gst_mode, is_active, tagline, image_url)
       values ($1,$2,$3,$4,$5,$6,$7,5,'include',true,$8,'https://karoonline.in/logo.png')
       returning id, name, price`,
      [vid, name, price, mrp, stock, unit, cats[cat] ?? null, MARK],
    );
    productIds.push({ id: ins.rows[0].id, name: ins.rows[0].name, price: Number(ins.rows[0].price) });
  }

  // Clear prior demo invoices/orders/leads for this vendor
  await client.query(`delete from shop_invoices where vendor_id=$1 and coalesce(note,'') like $2`, [vid, `${MARK}%`]);
  await client.query(`delete from shop_orders where vendor_id=$1 and coalesce(note,'') like $2`, [vid, `${MARK}%`]).catch(() => null);

  const oldLeads = await client.query(
    `select l.id from leads l join lead_notifications n on n.lead_id=l.id
      where n.vendor_id=$1 and l.note like $2`,
    [vid, `${MARK}%`],
  );
  for (const row of oldLeads.rows) {
    await client.query(`delete from lead_messages where lead_id=$1`, [row.id]);
    await client.query(`delete from lead_notifications where lead_id=$1`, [row.id]);
    await client.query(`delete from leads where id=$1`, [row.id]);
  }

  const year = new Date().getFullYear();
  const maxN = await client.query(
    `select coalesce(max(nullif(regexp_replace(number, '^.*-', ''), '')::int), 0) as n
       from shop_invoices where vendor_id=$1 and number like $2`,
    [vid, `INV-${year}-%`],
  );
  let n = Number(maxN.rows[0]?.n ?? 0);

  const billSets = [
    { status: "paid", pay: "cash", name: "Ramesh Gupta", phone: "9810012345", idxs: [0, 3, 6] },
    { status: "paid", pay: "upi", name: "Priya Sharma", phone: "9820098765", idxs: [1, 4] },
    { status: "paid", pay: "upi", name: "Walk-in", phone: null, idxs: [7, 9] },
    { status: "held", pay: "cash", name: "Suresh Hold", phone: "9876511111", idxs: [2, 5] },
    { status: "unpaid", pay: "credit", name: "Khata — Anita", phone: "9811122233", idxs: [0, 1, 8] },
  ];

  for (const b of billSets) {
    const items = b.idxs.map((i) => productIds[i]).filter(Boolean);
    if (!items.length) continue;
    const lines = items.map((p) => ({
      product_id: p.id,
      name: p.name,
      qty: 1,
      price: p.price,
      amount: p.price,
    }));
    const subtotal = lines.reduce((s, l) => s + l.amount, 0);
    const discount = b.status === "paid" ? Math.round(subtotal * 0.05 * 100) / 100 : 0;
    const after = subtotal - discount;
    const tax = Math.round(after * 0.05 * 100) / 100;
    const total = after + tax;
    n += 1;
    const number = b.status === "held" ? `HOLD-${year}-${String(n).padStart(4, "0")}` : `INV-${year}-${String(n).padStart(4, "0")}`;
    await client.query(
      `insert into shop_invoices
         (vendor_id, number, status, pay_mode, customer_name, customer_phone, items,
          subtotal, discount, tax, delivery, total, note, created_at)
       values ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,0,$11,$12, now() - ($13 || ' minutes')::interval)`,
      [
        vid,
        number,
        b.status,
        b.pay,
        b.name,
        b.phone,
        JSON.stringify(lines),
        subtotal,
        discount,
        tax,
        total,
        MARK,
        String((b.idxs[0] % 5) * 15),
      ],
    );
  }

  // One shop order
  const custId = await ensureCustomer("Neha Verma", "9000000299", lat + 0.004, lng + 0.003);
  if (productIds[0]) {
    const items = [
      { product_id: productIds[0].id, name: productIds[0].name, qty: 2, price: productIds[0].price },
      productIds[3]
        ? { product_id: productIds[3].id, name: productIds[3].name, qty: 1, price: productIds[3].price }
        : null,
    ].filter(Boolean);
    const total = items.reduce((s: number, i: any) => s + i.qty * i.price, 0);
    await client.query(
      `insert into shop_orders (code, vendor_id, customer_id, visitor_name, visitor_phone, address, note, items, total_inr, status)
       values ($1,$2,$3,'Neha Verma','9000000299','Flat 12B, Green Park, Delhi',$4,$5::jsonb,$6,'new')`,
      [`ORD-${Date.now().toString().slice(-8)}`, vid, custId, MARK, JSON.stringify(items), total],
    ).catch((e) => console.warn("order skip", e.message));
  }

  const leadPeople = [
    { name: "Aman Khan", phone: "9000000301", svc: "Electrician", note: "Fan nahi chal raha, aaj shaam chahiye", status: "pending" },
    { name: "Meera Joshi", phone: "9000000302", svc: "Plumber", note: "Kitchen tap leak — urgent", status: "pending" },
    { name: "Vikram Singh", phone: "9000000303", svc: "AC repair", note: "Split AC not cooling", status: "accepted" },
    { name: "Kavita Devi", phone: "9000000304", svc: "Electrician", note: "New point for AC", status: "accepted" },
    { name: "Rohit Yadav", phone: "9000000305", svc: "Plumber", note: "Bathroom blockage", status: "success" },
  ];

  for (const [i, person] of leadPeople.entries()) {
    const cid = await ensureCustomer(person.name, person.phone, lat + (i + 1) * 0.003, lng - (i + 1) * 0.002);
    const lead = (
      await client.query(
        `insert into leads (customer_id, customer_name, customer_phone, sub_category_name, note, status, source,
                            address, lat, lng, search_radius_km, accepted_count, max_slots, accepted_vendor_ids)
         values ($1,$2,$3,$4,$5,'placed','quick',$6,$7,$8,5,
                 $9,3, case when $10::text = 'pending' then '{}'::uuid[] else array[$11]::uuid[] end)
         returning id`,
        [
          cid,
          person.name,
          person.phone,
          person.svc,
          `${MARK} · ${person.note}`,
          `Near shop · Delhi`,
          lat + (i + 1) * 0.003,
          lng - (i + 1) * 0.002,
          person.status === "pending" ? 0 : 1,
          person.status,
          vid,
        ],
      )
    ).rows[0];
    const st = person.status === "pending" ? "pending" : person.status === "success" ? "success" : "accepted";
    await client.query(
      `insert into lead_notifications (lead_id, vendor_id, status, created_at, responded_at, sub_category_name)
       values ($1,$2,$3, now()-($4||' minutes')::interval, case when $3='pending' then null else now() end, $5)`,
      [lead.id, vid, st, String(8 + i * 6), person.svc],
    );
  }

  await client.query(`insert into vendor_wallets (vendor_id) values ($1) on conflict (vendor_id) do nothing`, [vid]);
  await client.query(`update vendor_wallets set leadx_coins = greatest(coalesce(leadx_coins,0), 250) where vendor_id=$1`, [vid]);

  const counts = await client.query(
    `select
       (select count(*) from shop_products where user_id=$1) as products,
       (select count(*) from shop_invoices where vendor_id=$1) as bills,
       (select count(*) from lead_notifications where vendor_id=$1) as leads,
       (select leadx_coins from vendor_wallets where vendor_id=$1) as coins`,
    [vid],
  );
  console.log(JSON.stringify({ vendor: v.business_name, phone: phoneArg, ...counts.rows[0] }, null, 2));
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await client.end().catch(() => null);
  });
