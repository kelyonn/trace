/**
 * Global logistics / 3PL: warehouses, carriers, shippers and service levels,
 * shipments with transit times and on-time performance, exceptions and daily
 * warehouse throughput.
 */
import { calendarSql, cum, geoSql, list, MACROS } from "./geo.js";
import type { DatasetDef } from "./types.js";

const CARRIERS: [string, string][] = [
  ["Northline Freight", "Road"], ["Atlas Parcel", "Parcel"], ["Blue Meridian Ocean", "Ocean"], ["SkyBridge Air Cargo", "Air"],
  ["Continental Rail", "Rail"], ["Swift Lane Express", "Parcel"], ["Harbor & Co. Shipping", "Ocean"], ["TerraHaul", "Road"],
  ["Polar Air Logistics", "Air"], ["Corridor Intermodal", "Rail"], ["Metro Last Mile", "Parcel"], ["Ridgeway Trucking", "Road"],
  ["Pacific Link Lines", "Ocean"], ["Aerolift", "Air"], ["Greenroute Electric", "Road"], ["Sahara Transit", "Road"]
];
const SHIPPER_HEADS = ["Acme", "Boreal", "Cobalt", "Dynamo", "Evergreen", "Falcon", "Globex", "Helix", "Initech", "Juniper", "Kestrel", "Larkspur", "Monarch", "Nimbus", "Oakridge", "Prism"];
const SHIPPER_TAILS = ["Foods", "Pharma", "Electronics", "Apparel", "Automotive", "Chemicals", "Home Goods", "Beverages", "Industrial", "Retail"];

const START = "2023-01-01";
const END = "2026-11-01";

export const logistics: DatasetDef = {
  key: "logistics-network",
  name: "Global Logistics Network",
  domain: "Supply chain",
  description:
    "A third-party logistics network: warehouses, carriers, shippers and service levels, shipments with on-time performance, exceptions and daily warehouse throughput.",
  factHint: "shipments",
  unit: "shipments",
  scales: { small: 500_000, medium: 2_500_000, large: 10_000_000, xl: 40_000_000 },
  steps(n) {
    const warehouses = Math.min(400, 40 + Math.round(n / 50_000));
    const shippers = Math.max(500, Math.round(n / 1_500));
    return [
      {
        label: "Geography, carriers and service levels",
        weight: 1,
        sql:
          MACROS +
          geoSql(true) +
          calendarSql({
            start: START,
            end: END,
            growth: 0.12,
            monthly: [0.88, 0.86, 0.97, 0.98, 1.0, 1.0, 0.95, 0.98, 1.05, 1.12, 1.22, 1.08],
            weekday: [1.12, 1.1, 1.08, 1.06, 1.1, 0.42, 0.18]
          }) +
          `
CREATE TABLE carriers (id INTEGER PRIMARY KEY, name VARCHAR NOT NULL, transport_mode VARCHAR NOT NULL, contract_type VARCHAR NOT NULL);
INSERT INTO carriers VALUES ${CARRIERS.map((c, i) => `(${i + 1}, '${c[0].replace(/'/g, "''")}', '${c[1]}', '${["Spot", "Contract", "Dedicated"][i % 3]}')`).join(", ")};
CREATE TABLE service_levels (id INTEGER PRIMARY KEY, name VARCHAR NOT NULL, promised_days INTEGER NOT NULL);
INSERT INTO service_levels VALUES (1, 'Economy', 9), (2, 'Standard', 5), (3, 'Express', 2), (4, 'Same day', 0), (5, 'Freight (LTL)', 7), (6, 'Freight (FTL)', 4);
`
      },
      {
        label: "Warehouses and shippers",
        weight: 1,
        sql: `
CREATE TABLE warehouses (
  id INTEGER PRIMARY KEY, code VARCHAR NOT NULL, name VARCHAR NOT NULL, city_id INTEGER NOT NULL REFERENCES cities(id),
  warehouse_type VARCHAR NOT NULL, capacity_pallets INTEGER NOT NULL, automated BOOLEAN NOT NULL, opened_on DATE NOT NULL
);
INSERT INTO warehouses
WITH b AS (SELECT i AS id, u(i, 201) x FROM range(1, ${warehouses + 1}) t(i)),
c AS (SELECT b.id, g.city_id FROM b ASOF JOIN geo_w g ON b.x >= g.cum_lo)
SELECT c.id, 'WH-' || lpad(c.id::VARCHAR, 3, '0'),
  ci.name || ' ' || wpick(['Distribution Center', 'Fulfillment Center', 'Cross-dock', 'Cold Store'], ${cum([40, 35, 15, 10])}, u(c.id, 202)),
  c.city_id, wpick(['Distribution Center', 'Fulfillment Center', 'Cross-dock', 'Cold Store'], ${cum([40, 35, 15, 10])}, u(c.id, 202)),
  CAST(2000 + floor(u(c.id, 203) * 48000) AS INTEGER), u(c.id, 204) < 0.35, DATE '2008-01-01' + CAST(floor(u(c.id, 205) * 5400) AS INTEGER)
FROM c JOIN cities ci ON ci.id = c.city_id;

CREATE TABLE shippers (
  id INTEGER PRIMARY KEY, name VARCHAR NOT NULL, industry VARCHAR NOT NULL, account_tier VARCHAR NOT NULL,
  country_id INTEGER NOT NULL REFERENCES countries(id), onboarded_on DATE NOT NULL
);
INSERT INTO shippers
WITH b AS (SELECT i AS id, u(i, 211) x FROM range(1, ${shippers + 1}) t(i)),
c AS (SELECT b.id, cw.country_id FROM b ASOF JOIN country_w cw ON b.x >= cw.cum_lo)
SELECT id,
  (${list(SHIPPER_HEADS)})[1 + id % ${SHIPPER_HEADS.length}] || ' ' || (${list(SHIPPER_TAILS)})[1 + (id // ${SHIPPER_HEADS.length}) % ${SHIPPER_TAILS.length}] || CASE WHEN id > ${SHIPPER_HEADS.length * SHIPPER_TAILS.length} THEN ' ' || (id // ${SHIPPER_HEADS.length * SHIPPER_TAILS.length})::VARCHAR ELSE '' END,
  (${list(SHIPPER_TAILS)})[1 + (id // ${SHIPPER_HEADS.length}) % ${SHIPPER_TAILS.length}],
  wpick(['Strategic', 'Key', 'Growth', 'Standard'], ${cum([5, 15, 30, 50])}, u(id, 212)), country_id,
  DATE '2015-01-01' + CAST(floor(u(id, 213) * 4000) AS INTEGER)
FROM c;
`
      },
      {
        label: `Shipments (~${n.toLocaleString("en-US")})`,
        weight: 14,
        sql: `
CREATE TABLE shipments (
  id BIGINT, shipment_ref VARCHAR, shipper_id INTEGER, carrier_id INTEGER, service_level_id INTEGER,
  origin_warehouse_id INTEGER, destination_city_id INTEGER, shipped_at TIMESTAMP, ship_date DATE, promised_date DATE,
  delivered_date DATE, transit_days INTEGER, delay_days INTEGER, on_time BOOLEAN, status VARCHAR, pieces INTEGER,
  weight_kg DECIMAL(12, 1), volume_m3 DECIMAL(10, 2), distance_km INTEGER, freight_cost DECIMAL(14, 2),
  fuel_surcharge DECIMAL(14, 2), revenue DECIMAL(14, 2), co2_kg DECIMAL(12, 1),
  FOREIGN KEY (shipper_id) REFERENCES shippers(id), FOREIGN KEY (carrier_id) REFERENCES carriers(id),
  FOREIGN KEY (service_level_id) REFERENCES service_levels(id), FOREIGN KEY (origin_warehouse_id) REFERENCES warehouses(id),
  FOREIGN KEY (destination_city_id) REFERENCES cities(id)
);
INSERT INTO shipments
WITH b AS (SELECT i AS id, u(i, 221) x1, u(i, 222) x2 FROM range(1, ${n + 1}) t(i)),
d AS (SELECT b.*, c.d AS ship_date, c.yr FROM b ASOF JOIN cal c ON b.x1 >= c.cum_lo),
g AS (SELECT d.*, gw.city_id AS destination_city_id FROM d ASOF JOIN geo_w gw ON d.x2 >= gw.cum_lo),
s AS (
  SELECT g.*,
    CAST(1 + floor(${shippers} * pow(u(g.id, 223), 2.1)) AS INTEGER) AS shipper_id,
    CAST(1 + floor(u(g.id, 224) * ${warehouses}) AS INTEGER) AS origin_warehouse_id,
    wpick([1, 2, 3, 4, 5, 6], ${cum([22, 38, 18, 4, 11, 7])}, u(g.id, 225)) AS service_level_id
  FROM g
), m AS (
  SELECT s.*, sl.promised_days,
    CASE WHEN wo.city_id = s.destination_city_id THEN 15 + u(s.id, 226) * 60
         WHEN co_o.region_id = co_d.region_id THEN 120 + u(s.id, 226) * 1400
         ELSE 2500 + u(s.id, 226) * 9500 END AS dist,
    co_o.region_id <> co_d.region_id AS intercontinental
  FROM s
  JOIN service_levels sl ON sl.id = s.service_level_id
  JOIN warehouses wo ON wo.id = s.origin_warehouse_id
  JOIN cities cio ON cio.id = wo.city_id JOIN countries co_o ON co_o.id = cio.country_id
  JOIN cities cid ON cid.id = s.destination_city_id JOIN countries co_d ON co_d.id = cid.country_id
), c AS (
  SELECT m.*,
    CASE
      WHEN intercontinental AND u(m.id, 227) < 0.55 THEN wpick([3, 7, 13], ${cum([50, 30, 20])}, u(m.id, 228))
      WHEN intercontinental THEN wpick([4, 9, 14], ${cum([45, 35, 20])}, u(m.id, 228))
      WHEN service_level_id IN (5, 6) THEN wpick([1, 8, 12, 16, 5, 10], ${cum([22, 18, 16, 12, 18, 14])}, u(m.id, 228))
      ELSE wpick([2, 6, 11, 15, 1, 12], ${cum([30, 25, 22, 11, 6, 6])}, u(m.id, 228))
    END AS carrier_id
  FROM m
), t AS (
  SELECT c.*,
    CAST(greatest(0, round(c.promised_days * (0.55 + 0.4 * u(c.id, 229)) + CASE WHEN u(c.id, 230) < CASE WHEN month(c.ship_date) IN (11, 12) THEN 0.2 ELSE 0.1 END THEN 1 + floor(-ln(1 - u(c.id, 231)) * 2.2) ELSE 0 END)) AS INTEGER)
      + CASE WHEN intercontinental THEN 3 ELSE 0 END AS transit,
    CAST(1 + floor(-ln(1 - u(c.id, 232)) * 6) AS INTEGER) AS pieces,
    round(2 + -ln(1 - u(c.id, 233)) * CASE WHEN c.service_level_id IN (5, 6) THEN 2400 ELSE 18 END, 1) AS kg
  FROM c
)
SELECT id, 'SH' || lpad(id::VARCHAR, 11, '0'), shipper_id, carrier_id, service_level_id, origin_warehouse_id, destination_city_id,
  ship_date + to_seconds(CAST(5 * 3600 + floor(u(id, 234) * 16 * 3600) AS BIGINT)),
  ship_date,
  ship_date + promised_days + CASE WHEN intercontinental THEN 3 ELSE 0 END,
  CASE WHEN ship_date + transit < DATE '${END}' AND u(id, 235) > 0.004 THEN ship_date + transit END,
  transit,
  transit - promised_days - CASE WHEN intercontinental THEN 3 ELSE 0 END,
  transit <= promised_days + CASE WHEN intercontinental THEN 3 ELSE 0 END,
  CASE WHEN u(id, 235) <= 0.004 THEN 'Lost' WHEN ship_date + transit >= DATE '${END}' THEN 'In transit'
       WHEN u(id, 236) < 0.012 THEN 'Returned to sender' ELSE 'Delivered' END,
  pieces, kg, round(kg / 180 + u(id, 237) * 0.4, 2), CAST(dist AS INTEGER),
  round((9 + kg * 0.08 + dist * 0.012 * sqrt(kg)) * CASE service_level_id WHEN 3 THEN 1.9 WHEN 4 THEN 2.8 WHEN 1 THEN 0.8 ELSE 1 END * (1 + 0.04 * (yr - 2023)), 2),
  round((9 + kg * 0.08 + dist * 0.012 * sqrt(kg)) * (0.06 + 0.06 * (yr = 2025)::INTEGER + 0.03 * u(id, 238)), 2),
  round((9 + kg * 0.08 + dist * 0.012 * sqrt(kg)) * CASE service_level_id WHEN 3 THEN 1.9 WHEN 4 THEN 2.8 WHEN 1 THEN 0.8 ELSE 1 END * (1 + 0.04 * (yr - 2023)) * (1.12 + 0.18 * u(id, 239)), 2),
  round(kg / 1000 * dist * CASE WHEN carrier_id IN (4, 9, 14) THEN 0.6 WHEN carrier_id IN (3, 7, 13) THEN 0.015 WHEN carrier_id IN (5, 10) THEN 0.03 WHEN carrier_id = 15 THEN 0.02 ELSE 0.1 END, 1)
FROM t;
`
      },
      {
        label: "Exceptions and warehouse throughput",
        weight: 2,
        sql: `
CREATE TABLE shipment_exceptions AS
SELECT CAST(row_number() OVER () AS BIGINT) AS id, s.id AS shipment_id,
  s.ship_date + CAST(floor(u(s.id, 241) * greatest(1, s.transit_days)) AS INTEGER) AS occurred_on,
  wpick(['Weather delay', 'Customs hold', 'Address issue', 'Damaged in transit', 'Capacity shortfall', 'Missed connection'], ${cum([22, 14, 18, 12, 20, 14])}, u(s.id, 242)) AS exception_type,
  round(1 + -ln(1 - u(s.id, 243)) * 30, 1) AS resolution_hours,
  CAST(round(s.freight_cost * (0.05 + 0.3 * u(s.id, 244)), 2) AS DECIMAL(14, 2)) AS cost_impact
FROM shipments s
WHERE NOT s.on_time OR u(s.id, 240) < 0.015;

CREATE TABLE warehouse_throughput AS
WITH d AS (SELECT CAST(dt AS DATE) AS day FROM range(DATE '${START}', DATE '${END}', INTERVAL 1 DAY) t(dt)),
o AS (SELECT origin_warehouse_id AS warehouse_id, ship_date AS day, COUNT(*) AS outbound, SUM(pieces) AS pieces FROM shipments GROUP BY 1, 2)
SELECT CAST(row_number() OVER (ORDER BY w.id, d.day) AS BIGINT) AS id, w.id AS warehouse_id, d.day,
  CAST(COALESCE(o.pieces, 0) * (0.9 + 0.25 * u(w.id, epoch(d.day))) AS INTEGER) AS inbound_units,
  CAST(COALESCE(o.pieces, 0) AS INTEGER) AS outbound_units,
  CAST(COALESCE(o.outbound, 0) AS INTEGER) AS outbound_shipments,
  round(COALESCE(o.pieces, 0) * CASE WHEN w.automated THEN 0.025 ELSE 0.06 END + 16, 1) AS labor_hours
FROM warehouses w CROSS JOIN d
LEFT JOIN o ON o.warehouse_id = w.id AND o.day = d.day
WHERE d.day >= w.opened_on;
`
      }
    ];
  }
};
