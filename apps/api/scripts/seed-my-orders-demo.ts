/**
 * Seed prototype-style My Orders (Silai / Massage / Cat food) into DigitalOcean
 * for demo customer phones — not client fallback.
 *
 *   npx tsx scripts/seed-my-orders-demo.ts
 *   npx tsx scripts/seed-my-orders-demo.ts 9540068380
 */
import "dotenv/config";
import { createHash, randomUUID } from "crypto";
import { getPool } from "../src/lib/pg-client.js";

const MARK = "demo-my-orders-v1";
const PHONES = process.argv.slice(2).length
  ? process.argv.slice(2)
  : ["9540068380", "9999999999", "9000000991"];

function slugId(key: string) {
  const h = createHash("sha1").update(`${MARK}:${key}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

type VendorSeed = { key: string; business: string; owner: string; rating: number };
const VENDORS: VendorSeed[] = [
  { key: "shabnam", business: "Shabnam Tailors", owner: "Shabnam", rating: 4.9 },
  { key: "giddu", business: "Giddu Stitch", owner: "Giddu", rating: 4.7 },
  { key: "neha-silai", business: "Neha Silai", owner: "Neha", rating: 4.8 },
  { key: "ramesh-tailor", business: "Ramesh Tailor", owner: "Ramesh", rating: 4.5 },
  { key: "old-delhi-silai", business: "Old Delhi Silai", owner: "Imran", rating: 4.2 },
  { key: "zen", business: "Zen Body Massage", owner: "Zen", rating: 4.9 },
  { key: "calm-spa", business: "Calm Spa", owner: "Priya", rating: 4.8 },
  { key: "ayur", business: "Ayur Touch", owner: "Ayu", rating: 4.6 },
  { key: "home-heal", business: "Home Heal", owner: "Farah", rating: 4.3 },
  { key: "pet", business: "Pet Paradise", owner: "Ritu", rating: 4.8 },
  { key: "paws", business: "Paws Mart", owner: "Aman", rating: 4.5 },
  { key: "furry", business: "Furry Friends", owner: "Sana", rating: 4.4 },
];

async function ensureUser(client: Awaited<ReturnType<ReturnType<typeof getPool>["connect"]>>, phone: string) {
  await client.query(
    `insert into test_accounts (phone, otp_code, enabled) values ($1,'1234',true)
     on conflict (phone) do update set otp_code='1234', enabled=true`,
    [phone],
  );
  const hit = await client.query(`select id from local_users where phone = $1 limit 1`, [phone]);
  if (hit.rows[0]) return hit.rows[0].id as string;
  const id = randomUUID();
  await client.query(
    `insert into local_users (id, email, phone, password_hash, user_metadata, name)
     values ($1, $2, $3, 'demo', $4::jsonb, $5)`,
    [id, `phone-${phone}@auth.karoonline.local`, phone, JSON.stringify({ demo: MARK }), `Demo ${phone.slice(-4)}`],
  );
  await client.query(
    `insert into customers (user_id, name, phone) values ($1,$2,$3)
     on conflict (user_id) do nothing`,
    [id, `Demo ${phone.slice(-4)}`, phone],
  );
  return id;
}

async function ensureVendor(client: Awaited<ReturnType<ReturnType<typeof getPool>["connect"]>>, v: VendorSeed) {
  const uid = slugId(`vendor:${v.key}`);
  const phone = `90${createHash("sha1").update(v.key).digest("hex").replace(/\D/g, "").slice(0, 8)}`.slice(0, 10);
  await client.query(
    `insert into local_users (id, email, phone, password_hash, user_metadata, name)
     values ($1,$2,$3,'demo',$4::jsonb,$5)
     on conflict (id) do update set name=excluded.name, user_metadata=excluded.user_metadata`,
    [uid, `demo-${v.key}@karoonline.local`, phone, JSON.stringify({ demo: MARK, vendor: v.key }), v.owner],
  );
  await client.query(
    `insert into vendors (id, user_id, business_name, owner_name, status, is_online, is_blocked, lat, lng, service_radius_km, rating_avg)
     values ($1,$2,$3,$4,'active',true,false,28.6562,77.231,8,$5)
     on conflict (user_id) do update set
       business_name=excluded.business_name,
       owner_name=excluded.owner_name,
       status='active',
       is_online=true,
       rating_avg=excluded.rating_avg`,
    [uid, uid, v.business, v.owner, v.rating],
  );
  return uid;
}

/** Prototype Badlein catalogs (TL_CAT / Salon / Pets) — emoji stored in image_url. */
const VENDOR_PRODUCTS: Record<string, { emoji: string; name: string; price: number }[]> = {
  shabnam: [
    { emoji: "🧵", name: "Pant Pajama Silai", price: 450 },
    { emoji: "👘", name: "Kurta Pajama", price: 650 },
    { emoji: "👚", name: "Blouse stitching", price: 350 },
    { emoji: "👔", name: "Shirt silai", price: 400 },
    { emoji: "✂️", name: "Alteration", price: 100 },
    { emoji: "🤵", name: "Suit stitching", price: 1800 },
  ],
  zen: [
    { emoji: "💆", name: "Body massage", price: 800 },
    { emoji: "💆", name: "Head massage", price: 299 },
    { emoji: "🦶", name: "Foot massage", price: 399 },
    { emoji: "🧖", name: "Facial", price: 699 },
    { emoji: "🧴", name: "Hair spa", price: 899 },
    { emoji: "💅", name: "Manicure", price: 399 },
  ],
  pet: [
    { emoji: "🐈", name: "Cat food", price: 620 },
    { emoji: "🐕", name: "Dog grooming", price: 699 },
    { emoji: "🦴", name: "Dog treats", price: 250 },
    { emoji: "💉", name: "Vet visit", price: 500 },
    { emoji: "🛁", name: "Pet bath", price: 399 },
    { emoji: "🏠", name: "Pet boarding", price: 600 },
  ],
};

async function ensureVendorProducts(
  client: Awaited<ReturnType<ReturnType<typeof getPool>["connect"]>>,
  vendorKey: string,
  userId: string,
) {
  const catalog = VENDOR_PRODUCTS[vendorKey];
  if (!catalog) return;
  for (let i = 0; i < catalog.length; i++) {
    const p = catalog[i]!;
    const hit = await client.query(
      `select id from shop_products where user_id = $1 and lower(name) = lower($2) limit 1`,
      [userId, p.name],
    );
    if (hit.rows[0]) {
      await client.query(
        `update shop_products
            set price = $3, mrp = $3, image_url = $4, is_active = true, sort_order = $5, updated_at = now()
          where id = $1 and user_id = $2`,
        [hit.rows[0].id, userId, p.price, p.emoji, i],
      );
      continue;
    }
    await client.query(
      `insert into shop_products
         (user_id, name, price, mrp, stock, unit, is_active, image_url, sort_order, tagline)
       values ($1,$2,$3,$3,99,'svc',true,$4,$5,$6)`,
      [userId, p.name, p.price, p.emoji, i, MARK],
    );
  }
  console.log("  products", vendorKey, catalog.length);
}

async function main() {
  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query("begin");

    const vendorIds: Record<string, string> = {};
    for (const v of VENDORS) vendorIds[v.key] = await ensureVendor(client, v);
    for (const key of Object.keys(VENDOR_PRODUCTS)) {
      await ensureVendorProducts(client, key, vendorIds[key]!);
    }

    type OrderSpec = {
      key: string;
      service: string;
      icon: string;
      amount: number;
      status: string;
      approved: string;
      others: { key: string; status: "accepted" | "pending"; hoursAgo: number; unread?: number }[];
      daysAgo: number;
    };

    const orders: OrderSpec[] = [
      {
        key: "silai",
        service: "Pant Pajama Silai",
        icon: "🧵",
        amount: 450,
        status: "processing",
        approved: "shabnam",
        daysAgo: 12,
        others: [
          { key: "shabnam", status: "accepted", hoursAgo: 2 },
          { key: "giddu", status: "accepted", hoursAgo: 1, unread: 2 },
          { key: "neha-silai", status: "pending", hoursAgo: 3 },
          { key: "ramesh-tailor", status: "pending", hoursAgo: 20 },
          { key: "old-delhi-silai", status: "accepted", hoursAgo: 30 },
        ],
      },
      {
        key: "massage",
        service: "Body massage",
        icon: "💆",
        amount: 800,
        status: "processing",
        approved: "zen",
        daysAgo: 14,
        others: [
          { key: "zen", status: "accepted", hoursAgo: 4 },
          { key: "calm-spa", status: "accepted", hoursAgo: 5, unread: 1 },
          { key: "ayur", status: "pending", hoursAgo: 6 },
          { key: "home-heal", status: "accepted", hoursAgo: 28 },
        ],
      },
      {
        key: "catfood",
        service: "Cat food",
        icon: "🐈",
        amount: 620,
        status: "delivered",
        approved: "pet",
        daysAgo: 19,
        others: [
          { key: "pet", status: "accepted", hoursAgo: 18 * 24 },
          { key: "paws", status: "accepted", hoursAgo: 18 * 24 },
          { key: "furry", status: "pending", hoursAgo: 19 * 24 },
        ],
      },
    ];

    for (const phone of PHONES) {
      const customerId = await ensureUser(client, phone);
      console.log("customer", phone, customerId);

      for (const o of orders) {
        const leadId = slugId(`lead:${phone}:${o.key}`);
        const approvedId = vendorIds[o.approved];
        const acceptedIds = o.others.filter((x) => x.status === "accepted").map((x) => vendorIds[x.key]);
        const created = new Date(Date.now() - o.daysAgo * 86400000);

        await client.query(`delete from lead_messages where lead_id = $1`, [leadId]);
        await client.query(`delete from lead_notifications where lead_id = $1`, [leadId]);
        await client.query(`delete from leads where id = $1`, [leadId]);

        await client.query(
          `insert into leads (
             id, customer_id, customer_name, customer_phone,
             sub_category_name, note, address, status,
             accepted_vendor_ids, accepted_count, customer_approved_vendor_id,
             source, lead_price_inr, created_at, updated_at, accepted_at
           ) values (
             $1,$2,$3,$4,$5,$6,$7,$8,$9::uuid[],$10,$11,$12,$13,$14,$14,$14
           )`,
          [
            leadId,
            customerId,
            `Demo ${phone.slice(-4)}`,
            phone,
            o.service,
            `${MARK} · ${o.icon}`,
            "Bara Hindu Rao, Delhi",
            o.status,
            acceptedIds,
            acceptedIds.length,
            approvedId,
            MARK,
            o.amount,
            created,
          ],
        );

        for (const n of o.others) {
          const vid = vendorIds[n.key];
          const offered = new Date(Date.now() - n.hoursAgo * 3600000);
          await client.query(
            `insert into lead_notifications (
               id, lead_id, vendor_id, status, created_at, responded_at, quoted_price, sub_category_name
             ) values ($1,$2,$3,$4,$5,$6,$7,$8)`,
            [
              randomUUID(),
              leadId,
              vid,
              n.status,
              offered,
              n.status === "accepted" ? offered : null,
              o.amount,
              o.service,
            ],
          );
          if ((n.unread ?? 0) > 0) {
            for (let i = 0; i < n.unread!; i++) {
              await client.query(
                `insert into lead_messages (id, lead_id, sender_id, recipient_id, body, kind, created_at)
                 values ($1,$2,$3,$4,$5,'text',$6)`,
                [
                  randomUUID(),
                  leadId,
                  vid,
                  customerId,
                  i === 0 ? "Namaste ji, main kaam kar sakta hoon 🙏" : "Photo bhejiye, quote deta hoon",
                  new Date(offered.getTime() + (i + 1) * 60000),
                ],
              );
            }
          }
        }
        console.log("  lead", o.service, leadId);
      }

      // Nearby shops My Orders (`reqListOv`) — shop_orders for digital shops.
      const shopSpecs: {
        key: string;
        vendor: string;
        status: string;
        total: number;
        items: { name: string; qty: number; price: number; emoji: string }[];
        hoursAgo: number;
      }[] = [
        {
          key: "kurti",
          vendor: "pet",
          status: "packing",
          total: 2148,
          hoursAgo: 2,
          items: [
            { name: "Printed Kurti – Teal", qty: 1, price: 649, emoji: "👗" },
            { name: "Cotton Saree – Pink", qty: 1, price: 1499, emoji: "🥻" },
          ],
        },
        {
          key: "jacket",
          vendor: "shabnam",
          status: "accepted",
          total: 1599,
          hoursAgo: 5,
          items: [{ name: "Hooded Jacket – Black", qty: 1, price: 1599, emoji: "🧥" }],
        },
        {
          key: "jeans",
          vendor: "pet",
          status: "out_for_delivery",
          total: 1199,
          hoursAgo: 28,
          items: [{ name: "Slim Fit Jeans – Indigo", qty: 1, price: 1199, emoji: "👖" }],
        },
        {
          key: "frock",
          vendor: "zen",
          status: "delivered",
          total: 1098,
          hoursAgo: 72,
          items: [{ name: "Kids Frock – Yellow", qty: 2, price: 549, emoji: "👧" }],
        },
        {
          key: "rej",
          vendor: "shabnam",
          status: "cancelled",
          total: 4999,
          hoursAgo: 40,
          items: [{ name: "Bridal makeup package", qty: 1, price: 4999, emoji: "💅" }],
        },
      ];

      for (const s of shopSpecs) {
        const oid = slugId(`shopord:${phone}:${s.key}`);
        const vid = vendorIds[s.vendor]!;
        const created = new Date(Date.now() - s.hoursAgo * 3600000);
        await client.query(`delete from shop_orders where id = $1`, [oid]);
        await client.query(
          `insert into shop_orders (
             id, code, vendor_id, customer_id, visitor_name, visitor_phone,
             address, note, items, total_inr, status, created_at, updated_at
           ) values (
             $1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12,$12
           )`,
          [
            oid,
            `demo-${s.key}`,
            vid,
            customerId,
            `Demo ${phone.slice(-4)}`,
            phone,
            "45 Sadar Bazar Road, Sadar Bazar, Delhi",
            MARK,
            JSON.stringify(
              s.items.map((it) => ({
                name: it.name,
                qty: it.qty,
                price: it.price,
                emoji: it.emoji,
              })),
            ),
            s.total,
            s.status,
            created,
          ],
        );
        console.log("  shop_order", s.items[0]?.name, s.status, oid);
      }

      // Enrich demo vendor addresses/ratings for mq-card header.
      await client.query(
        `update vendors set
           address = coalesce(nullif(address,''), '45 Sadar Bazar Road, Sadar Bazar'),
           city = coalesce(nullif(city,''), 'Delhi'),
           rating_count = greatest(coalesce(rating_count,0), 128)
         where user_id = any($1::uuid[])`,
        [Object.values(vendorIds)],
      );
    }

    await client.query("commit");
    console.log("seed-my-orders-demo done");
  } catch (e) {
    await client.query("rollback");
    throw e;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
