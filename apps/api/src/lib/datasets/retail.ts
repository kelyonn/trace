/**
 * Global retail enterprise: an omnichannel retailer across 30 countries with
 * stores, a product catalog, loyalty customers, promotions, orders, line-level
 * sales, returns, monthly inventory snapshots and store revenue targets.
 */
import { calendarSql, cum, geoSql, list, MACROS } from "./geo.js";
import type { DatasetDef } from "./types.js";

const CATEGORIES: { name: string; subs: string[]; price: number; weight: number; returns: number; qty: number }[] = [
  { name: "Electronics", subs: ["Smartphones", "Laptops", "Audio", "Wearables", "Cameras"], price: 380, weight: 8, returns: 0.05, qty: 0.25 },
  { name: "Home & Kitchen", subs: ["Cookware", "Small appliances", "Furniture", "Bedding", "Décor"], price: 85, weight: 12, returns: 0.035, qty: 0.4 },
  { name: "Apparel", subs: ["Menswear", "Womenswear", "Kidswear", "Footwear", "Outerwear"], price: 45, weight: 16, returns: 0.11, qty: 0.6 },
  { name: "Beauty", subs: ["Skincare", "Makeup", "Haircare", "Fragrance"], price: 28, weight: 9, returns: 0.02, qty: 0.9 },
  { name: "Grocery", subs: ["Fresh produce", "Pantry", "Beverages", "Snacks", "Frozen"], price: 6, weight: 20, returns: 0.005, qty: 2.2 },
  { name: "Sports & Outdoors", subs: ["Fitness", "Cycling", "Camping", "Team sports"], price: 70, weight: 7, returns: 0.04, qty: 0.35 },
  { name: "Toys & Games", subs: ["Board games", "Building sets", "Dolls & figures", "Outdoor play"], price: 32, weight: 6, returns: 0.03, qty: 0.5 },
  { name: "Health", subs: ["Vitamins", "Personal care", "Medical supplies"], price: 18, weight: 6, returns: 0.01, qty: 0.9 },
  { name: "Office", subs: ["Stationery", "Office furniture", "Printers & ink"], price: 40, weight: 5, returns: 0.025, qty: 0.8 },
  { name: "Automotive", subs: ["Parts", "Accessories", "Tools"], price: 55, weight: 4, returns: 0.03, qty: 0.4 },
  { name: "Books & Media", subs: ["Fiction", "Non-fiction", "Music", "Video games"], price: 22, weight: 5, returns: 0.02, qty: 0.5 },
  { name: "Pet Supplies", subs: ["Dog", "Cat", "Aquatics"], price: 25, weight: 4, returns: 0.015, qty: 1.2 }
];

const BRAND_HEADS = ["Nord", "Vel", "Aster", "Brio", "Calla", "Dune", "Ember", "Flux", "Gala", "Halo", "Iris", "Juno", "Kite", "Luma", "Mira", "Nova", "Orla", "Pike", "Quill", "Rivo", "Sola", "Tova", "Umbra", "Vista", "Wren", "Zeph"];
const BRAND_TAILS = ["vik", "ora", "line", "craft", "works", "co", "lab", "wear", "home", "max", "ly", "field"];
const MODELS = ["One", "Pro", "Max", "Lite", "Plus", "Air", "Classic", "Sport", "Mini", "Ultra", "Select", "Edge"];
const PROMO_THEMES = ["New Year", "Winter Clearance", "Valentine's", "Spring Refresh", "Easter", "Mother's Day", "Summer Kickoff", "Mid-Year Sale", "Back to School", "Autumn Savings", "Black Friday", "Holiday"];

const START = "2023-01-01";
const END = "2026-11-01";

export const retail: DatasetDef = {
  key: "retail-enterprise",
  name: "Global Retail Enterprise",
  domain: "Retail & e-commerce",
  description:
    "An omnichannel retailer in 30 countries: stores, catalog, loyalty customers, promotions, orders, line-level sales, returns, inventory and targets.",
  factHint: "sales",
  unit: "sales lines",
  scales: { small: 1_000_000, medium: 5_000_000, large: 20_000_000, xl: 60_000_000 },
  steps(n) {
    const orders = Math.round(n / 1.82);
    const customers = Math.max(20_000, Math.round(n / 20));
    const products = Math.min(40_000, 2_000 + Math.round(n / 800));
    const stores = Math.min(1_500, 120 + Math.round(n / 40_000));
    const staffPerStore = 24;
    const subs = CATEGORIES.flatMap((c, ci) => c.subs.map((s) => ({ cat: ci + 1, name: s, weight: c.weight / c.subs.length })));
    const subRows = subs.map((s, i) => `(${i + 1}, '${s.name.replace(/'/g, "''")}', ${s.cat})`).join(", ");
    const catRows = CATEGORIES.map((c, i) => `(${i + 1}, '${c.name.replace(/'/g, "''")}')`).join(", ");
    const catW = CATEGORIES.map((c, i) => `(${i + 1}, ${c.price}, ${c.returns}, ${c.qty})`).join(", ");
    const months = 46;

    return [
      {
        label: "Geography and calendar",
        weight: 1,
        sql:
          MACROS +
          geoSql(true) +
          calendarSql({
            start: START,
            end: END,
            growth: 0.17,
            monthly: [0.86, 0.8, 0.95, 0.97, 1.0, 0.98, 0.97, 1.02, 0.96, 1.04, 1.32, 1.62],
            weekday: [0.92, 0.9, 0.93, 1.0, 1.12, 1.3, 1.18],
            extra: "CASE WHEN month(d) = 11 AND day(d) BETWEEN 22 AND 28 AND isodow(d) = 5 THEN 3.2 ELSE 1 END"
          })
      },
      {
        label: "Catalog: categories, brands and products",
        weight: 2,
        sql: `
CREATE TABLE categories (id INTEGER PRIMARY KEY, name VARCHAR NOT NULL);
INSERT INTO categories VALUES ${catRows};
CREATE OR REPLACE TEMP TABLE cat_w AS SELECT * FROM (VALUES ${catW}) t(category_id, base_price, return_rate, qty_mult);
CREATE TABLE subcategories (id INTEGER PRIMARY KEY, name VARCHAR NOT NULL, category_id INTEGER NOT NULL REFERENCES categories(id));
INSERT INTO subcategories VALUES ${subRows};
CREATE OR REPLACE TEMP TABLE sub_w AS
  SELECT id AS subcategory_id, w, (SUM(w) OVER (ORDER BY id) - w) / SUM(w) OVER () AS cum_lo
  FROM (VALUES ${subs.map((s, i) => `(${i + 1}, ${s.weight.toFixed(4)})`).join(", ")}) t(id, w);

CREATE TABLE brands (id INTEGER PRIMARY KEY, name VARCHAR NOT NULL, tier VARCHAR NOT NULL, private_label BOOLEAN NOT NULL);
INSERT INTO brands
SELECT i,
  CASE WHEN i = 1 THEN 'Trace Basics' ELSE (${list(BRAND_HEADS)})[1 + (i % ${BRAND_HEADS.length})] || (${list(BRAND_TAILS)})[1 + (i // ${BRAND_HEADS.length}) % ${BRAND_TAILS.length}] END,
  CASE WHEN i = 1 THEN 'Value' ELSE wpick(['Value', 'Mainstream', 'Premium', 'Luxury'], ${cum([30, 45, 20, 5])}, u(i, 11)) END,
  i = 1
FROM range(1, 281) t(i);

CREATE TABLE products (
  id INTEGER PRIMARY KEY, sku VARCHAR NOT NULL, name VARCHAR NOT NULL,
  subcategory_id INTEGER NOT NULL REFERENCES subcategories(id), brand_id INTEGER NOT NULL REFERENCES brands(id),
  list_price DECIMAL(12, 2) NOT NULL, unit_cost DECIMAL(12, 2) NOT NULL, launched_on DATE NOT NULL
);
INSERT INTO products
WITH b AS (SELECT i AS id, u(i, 21) x1 FROM range(1, ${products + 1}) t(i)),
s AS (SELECT b.id, sw.subcategory_id FROM b ASOF JOIN sub_w sw ON b.x1 >= sw.cum_lo),
p AS (
  SELECT s.id, s.subcategory_id, sc.name AS sub_name, cw.base_price,
    CASE WHEN u(s.id, 22) < 0.12 THEN 1 ELSE 2 + floor(u(s.id, 23) * 279)::INTEGER END AS brand_id
  FROM s JOIN subcategories sc ON sc.id = s.subcategory_id JOIN cat_w cw ON cw.category_id = sc.category_id
)
SELECT p.id, 'SKU-' || lpad(p.id::VARCHAR, 7, '0'),
  br.name || ' ' || p.sub_name || ' ' || pick(${list(MODELS)}, u(p.id, 24)) || ' ' || (100 + p.id % 900)::VARCHAR,
  p.subcategory_id, p.brand_id,
  round(p.base_price * exp((u(p.id, 25) - 0.5) * 1.6) * CASE br.tier WHEN 'Value' THEN 0.6 WHEN 'Mainstream' THEN 1 WHEN 'Premium' THEN 1.7 ELSE 3.2 END, 2) AS lp,
  round(lp * (0.42 + 0.26 * u(p.id, 26)), 2),
  DATE '2018-01-01' + floor(u(p.id, 27) * 3200)::INTEGER
FROM p JOIN brands br ON br.id = p.brand_id;
`
      },
      {
        label: "Stores, staff and channels",
        weight: 1,
        sql: `
CREATE TABLE channels (id INTEGER PRIMARY KEY, name VARCHAR NOT NULL, is_digital BOOLEAN NOT NULL);
INSERT INTO channels VALUES (1, 'In-store', false), (2, 'Web', true), (3, 'Mobile app', true), (4, 'Marketplace', true), (5, 'Call center', false);

CREATE TABLE stores (
  id INTEGER PRIMARY KEY, store_code VARCHAR NOT NULL, name VARCHAR NOT NULL, store_format VARCHAR NOT NULL,
  city_id INTEGER NOT NULL REFERENCES cities(id), opened_on DATE NOT NULL, square_meters INTEGER NOT NULL
);
INSERT INTO stores
WITH b AS (SELECT i AS id, u(i, 31) x FROM range(1, ${stores + 1}) t(i)),
c AS (SELECT b.id, g.city_id FROM b ASOF JOIN geo_w g ON b.x >= g.cum_lo),
f AS (SELECT id, city_id, wpick(['Hypermarket', 'Superstore', 'Neighborhood', 'Outlet', 'Flagship'], ${cum([12, 30, 38, 14, 6])}, u(id, 32)) AS fmt FROM c)
SELECT f.id, 'ST-' || lpad(f.id::VARCHAR, 4, '0'), ci.name || ' ' || f.fmt || ' #' || f.id::VARCHAR, f.fmt, f.city_id,
  DATE '2004-01-01' + floor(pow(u(f.id, 33), 0.55) * 8000)::INTEGER,
  (CASE f.fmt WHEN 'Hypermarket' THEN 9000 WHEN 'Superstore' THEN 4500 WHEN 'Neighborhood' THEN 1200 WHEN 'Outlet' THEN 2200 ELSE 6000 END * (0.7 + 0.6 * u(f.id, 34)))::INTEGER
FROM f JOIN cities ci ON ci.id = f.city_id;

CREATE TABLE employees (id INTEGER PRIMARY KEY, name VARCHAR NOT NULL, store_id INTEGER NOT NULL REFERENCES stores(id), job_title VARCHAR NOT NULL, hired_on DATE NOT NULL);
INSERT INTO employees
SELECT i, person(i), 1 + ((i - 1) // ${staffPerStore}),
  CASE WHEN (i - 1) % ${staffPerStore} = 0 THEN 'Store manager' WHEN (i - 1) % ${staffPerStore} < 3 THEN 'Assistant manager'
       ELSE wpick(['Sales associate', 'Cashier', 'Stock associate', 'Visual merchandiser'], ${cum([45, 30, 18, 7])}, u(i, 41)) END,
  DATE '2010-01-01' + floor(u(i, 42) * 6100)::INTEGER
FROM range(1, ${stores * staffPerStore + 1}) t(i);

CREATE OR REPLACE TEMP TABLE store_w AS
WITH y AS (SELECT unnest([2023, 2024, 2025, 2026]) AS yr),
b AS (
  SELECT y.yr, s.id AS store_id,
    s.square_meters * pow(1 + g.growth, y.yr - 2023) * CASE WHEN year(s.opened_on) <= y.yr THEN 1 ELSE 0.0001 END AS w
  FROM y, stores s JOIN geo_w g ON g.city_id = s.city_id
)
SELECT yr, store_id, (SUM(w) OVER (PARTITION BY yr ORDER BY store_id) - w) / SUM(w) OVER (PARTITION BY yr) AS cum_lo FROM b;
`
      },
      {
        label: `Customers (${customers.toLocaleString("en-US")})`,
        weight: 2,
        sql: `
CREATE TABLE customer_segments (id INTEGER PRIMARY KEY, name VARCHAR NOT NULL);
INSERT INTO customer_segments VALUES (1, 'Consumer'), (2, 'Small business'), (3, 'Corporate'), (4, 'Education'), (5, 'Public sector');

CREATE TABLE customers (
  id INTEGER PRIMARY KEY, customer_code VARCHAR NOT NULL, name VARCHAR NOT NULL, email VARCHAR NOT NULL,
  segment_id INTEGER NOT NULL REFERENCES customer_segments(id), city_id INTEGER NOT NULL REFERENCES cities(id),
  signup_date DATE NOT NULL, loyalty_tier VARCHAR NOT NULL, age_band VARCHAR NOT NULL, marketing_opt_in BOOLEAN NOT NULL
);
INSERT INTO customers
WITH b AS (SELECT i AS id, u(i, 51) x FROM range(1, ${customers + 1}) t(i)),
c AS (SELECT b.id, g.city_id FROM b ASOF JOIN geo_w g ON b.x >= g.cum_lo)
SELECT c.id, 'C' || lpad(c.id::VARCHAR, 8, '0'), person(c.id) || ' · C' || lpad(c.id::VARCHAR, 8, '0'),
  lower(replace(person(c.id), ' ', '.')) || '.' || c.id::VARCHAR || '@example.com',
  wpick([1, 2, 3, 4, 5], ${cum([78, 10, 7, 3, 2])}, u(c.id, 52)), c.city_id,
  DATE '2016-01-01' + floor(pow(u(c.id, 53), 0.7) * 3950)::INTEGER,
  wpick(['None', 'Silver', 'Gold', 'Platinum'], ${cum([52, 28, 15, 5])}, u(c.id, 54)),
  wpick(['18–24', '25–34', '35–44', '45–54', '55–64', '65+'], ${cum([12, 24, 22, 18, 14, 10])}, u(c.id, 55)),
  u(c.id, 56) < 0.58
FROM c;
`
      },
      {
        label: "Promotions",
        weight: 0.5,
        sql: `
CREATE TABLE promotions (id INTEGER PRIMARY KEY, name VARCHAR NOT NULL, promo_type VARCHAR NOT NULL, discount_pct DECIMAL(5, 3) NOT NULL, starts_on DATE NOT NULL, ends_on DATE NOT NULL);
INSERT INTO promotions
WITH m AS (SELECT i AS mi, (DATE '${START}' + to_months(i::INTEGER))::DATE AS mstart FROM range(0, ${months}) t(i)),
k AS (SELECT mi, mstart, unnest([1, 2, 3, 4]) AS slot FROM m)
SELECT mi * 4 + slot,
  (${list(PROMO_THEMES)})[month(mstart)] || ' ' || year(mstart)::VARCHAR || ' · ' || (['Wave A', 'Wave B', 'Members', 'Online'])[slot],
  wpick(['Percentage off', 'Bundle', 'Clearance', 'Loyalty bonus'], ${cum([50, 20, 18, 12])}, u(mi * 4 + slot, 61)),
  round(0.05 + u(mi * 4 + slot, 62) * CASE WHEN month(mstart) IN (11, 12) THEN 0.35 ELSE 0.22 END, 3),
  mstart, (mstart + INTERVAL 1 MONTH - INTERVAL 1 DAY)::DATE
FROM k;
`
      },
      {
        label: `Orders (${orders.toLocaleString("en-US")})`,
        weight: 6,
        sql: `
CREATE TABLE orders AS
WITH b AS (SELECT i AS id, u(i, 1) x1, u(i, 2) x2 FROM range(1, ${orders + 1}) t(i)),
d AS (SELECT b.id, b.x2, c.d AS order_date, c.yr FROM b ASOF JOIN cal c ON b.x1 >= c.cum_lo),
s AS (SELECT d.*, sw.store_id FROM d ASOF JOIN store_w sw ON d.yr = sw.yr AND d.x2 >= sw.cum_lo),
c AS (
  SELECT s.*, wpick([1, 2, 3, 4, 5], ([${[
    [62, 22, 10, 4, 2],
    [57, 24, 13, 5, 1],
    [52, 26, 16, 5, 1],
    [48, 27, 19, 5, 1]
  ]
    .map((w) => cum(w))
    .join(", ")}])[s.yr - 2022], u(s.id, 5)) AS channel_id
  FROM s
)
SELECT CAST(id AS BIGINT) AS id,
  'SO-' || lpad(id::VARCHAR, 10, '0') AS order_number,
  order_date + to_seconds((8 * 3600 + floor(u(id, 3) * 13 * 3600))::BIGINT) AS ordered_at,
  order_date,
  CAST(1 + floor(${customers} * pow(u(id, 4), 1.9)) AS INTEGER) AS customer_id,
  store_id,
  channel_id,
  CASE WHEN channel_id = 1 THEN CAST((store_id - 1) * ${staffPerStore} + 1 + floor(u(id, 6) * ${staffPerStore}) AS INTEGER) END AS employee_id,
  wpick(['Card', 'Digital wallet', 'Cash', 'Gift card', 'Buy now, pay later'], ${cum([52, 24, 12, 4, 8])}, u(id, 7)) AS payment_method,
  wpick(['Completed', 'Cancelled', 'Refunded'], ${cum([95.5, 2.5, 2])}, u(id, 8)) AS order_status,
  CASE WHEN channel_id IN (2, 3, 4) THEN round(4.95 * (u(id, 10) < 0.6)::INTEGER, 2) ELSE 0 END AS shipping_fee,
  CAST(least(12, 1 + floor(-ln(1 - u(id, 9)) * 1.25)) AS INTEGER) AS line_count
FROM c;
`
      },
      {
        label: `Sales lines (~${n.toLocaleString("en-US")})`,
        weight: 14,
        sql: `
CREATE TABLE sales AS
WITH l AS (
  SELECT o.id AS order_id, o.order_date, o.customer_id, o.store_id, o.channel_id, unnest(range(o.line_count)) AS line_no
  FROM orders o
), n AS (SELECT row_number() OVER () AS id, l.* FROM l),
p AS (
  SELECT n.*, CAST(1 + floor(${products} * pow(u(n.id, 11), 2.3)) AS INTEGER) AS product_id,
    CASE WHEN u(n.id, 12) < CASE WHEN month(n.order_date) IN (11, 12) THEN 0.42 ELSE 0.22 END
      THEN CAST(((year(n.order_date) - 2023) * 12 + month(n.order_date) - 1) * 4 + 1 + floor(u(n.id, 13) * 4) AS INTEGER) END AS promotion_id
  FROM n
), v AS (
  SELECT p.*, cw.qty_mult, pr.list_price, pr.unit_cost, COALESCE(pm.discount_pct, 0) AS disc, co.vat_rate,
    year(p.order_date) - 2023 AS yrs
  FROM p
  JOIN products pr ON pr.id = p.product_id
  JOIN subcategories sc ON sc.id = pr.subcategory_id
  JOIN cat_w cw ON cw.category_id = sc.category_id
  LEFT JOIN promotions pm ON pm.id = p.promotion_id
  JOIN stores st ON st.id = p.store_id
  JOIN cities ci ON ci.id = st.city_id
  JOIN countries co ON co.id = ci.country_id
), q AS (
  SELECT v.*,
    CAST(1 + floor(-ln(1 - u(v.id, 14)) * v.qty_mult) AS INTEGER) AS quantity,
    round(v.list_price * (1 + 0.035 * v.yrs) * (0.97 + 0.06 * u(v.id, 15)), 2) AS unit_price
  FROM v
)
SELECT CAST(id AS BIGINT) AS id, order_id, CAST(line_no + 1 AS INTEGER) AS line_number, order_date AS sale_date,
  customer_id, store_id, channel_id, product_id, promotion_id, quantity,
  CAST(unit_price AS DECIMAL(12, 2)) AS unit_price,
  CAST(round(unit_price * quantity * disc, 2) AS DECIMAL(14, 2)) AS discount_amount,
  CAST(round(unit_price * quantity * (1 - disc), 2) AS DECIMAL(14, 2)) AS net_revenue,
  CAST(round(unit_cost * (1 + 0.03 * yrs) * quantity, 2) AS DECIMAL(14, 2)) AS cost_of_goods,
  CAST(round(unit_price * quantity * (1 - disc) - unit_cost * (1 + 0.03 * yrs) * quantity, 2) AS DECIMAL(14, 2)) AS gross_profit,
  CAST(round(unit_price * quantity * (1 - disc) * vat_rate, 2) AS DECIMAL(14, 2)) AS tax_amount
FROM q;
ALTER TABLE orders DROP COLUMN line_count;
`
      },
      {
        label: "Returns",
        weight: 2,
        sql: `
CREATE TABLE returns AS
SELECT CAST(row_number() OVER () AS BIGINT) AS id, s.id AS sale_id,
  s.sale_date + CAST(3 + floor(u(s.id, 21) * 35) AS INTEGER) AS returned_on,
  wpick(['Wrong size', 'Damaged', 'Not as described', 'Changed mind', 'Late delivery', 'Defective'], ${cum([24, 14, 16, 26, 8, 12])}, u(s.id, 22)) AS reason,
  CAST(round(s.net_revenue * (0.6 + 0.4 * u(s.id, 23)), 2) AS DECIMAL(14, 2)) AS refunded_amount,
  u(s.id, 24) < 0.7 AS restocked
FROM sales s
JOIN products p ON p.id = s.product_id
JOIN subcategories sc ON sc.id = p.subcategory_id
JOIN cat_w cw ON cw.category_id = sc.category_id
WHERE u(s.id, 20) < cw.return_rate;
`
      },
      {
        label: "Inventory snapshots and targets",
        weight: 2,
        sql: `
CREATE TABLE inventory_snapshots AS
WITH m AS (SELECT CAST(dt AS DATE) AS snapshot_month FROM range(DATE '${START}', DATE '${END}', INTERVAL 1 MONTH) t(dt)),
x AS (SELECT m.snapshot_month, s.id AS store_id, p.id AS product_id, p.unit_cost FROM m, stores s, (SELECT id, unit_cost FROM products WHERE id <= 60) p)
SELECT CAST(row_number() OVER () AS BIGINT) AS id, snapshot_month, store_id, product_id,
  CAST(floor(-ln(1 - u(store_id * 100000 + product_id, epoch(snapshot_month))) * 140) AS INTEGER) AS on_hand_units,
  CAST(floor(u(product_id * 100000 + store_id, epoch(snapshot_month)) * 60) AS INTEGER) AS on_order_units,
  CAST(round(floor(-ln(1 - u(store_id * 100000 + product_id, epoch(snapshot_month))) * 140) * unit_cost, 2) AS DECIMAL(14, 2)) AS stock_value
FROM x;

CREATE TABLE store_targets AS
SELECT CAST(row_number() OVER (ORDER BY s.store_id, s.m) AS INTEGER) AS id, s.store_id, s.m AS target_month,
  CAST(round(s.rev * (1.04 + 0.08 * u(s.store_id, epoch(s.m))), -2) AS DECIMAL(14, 2)) AS revenue_target
FROM (
  SELECT store_id, CAST(date_trunc('month', sale_date) AS DATE) AS m, SUM(net_revenue) AS rev
  FROM sales GROUP BY 1, 2
) s;
`
      }
    ];
  }
};
