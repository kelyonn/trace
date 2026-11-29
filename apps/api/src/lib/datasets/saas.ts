/**
 * B2B SaaS: accounts, plans, sales reps, subscriptions with upgrades and churn,
 * monthly invoices, product usage events and support tickets.
 */
import { calendarSql, cum, geoSql, list, MACROS } from "./geo.js";
import type { DatasetDef } from "./types.js";

const INDUSTRIES = [
  ["Software", "Technology"], ["IT services", "Technology"], ["Banking", "Financial services"], ["Insurance", "Financial services"],
  ["Hospitals", "Healthcare"], ["Pharma", "Healthcare"], ["Retail", "Consumer"], ["Media", "Consumer"],
  ["Manufacturing", "Industrial"], ["Logistics", "Industrial"], ["Energy", "Industrial"], ["Higher education", "Public"],
  ["Government", "Public"], ["Non-profit", "Public"], ["Real estate", "Services"], ["Consulting", "Services"]
];
const FEATURES = [
  ["Dashboards", "Analytics"], ["Reports", "Analytics"], ["Data export", "Analytics"], ["Alerts", "Analytics"],
  ["Workflows", "Automation"], ["Integrations", "Automation"], ["API", "Automation"], ["Scheduler", "Automation"],
  ["Docs", "Collaboration"], ["Comments", "Collaboration"], ["Shared spaces", "Collaboration"], ["Mobile app", "Collaboration"],
  ["SSO", "Admin"], ["Audit log", "Admin"], ["Permissions", "Admin"], ["Billing portal", "Admin"],
  ["AI assistant", "AI"], ["Smart search", "AI"]
];
const CO_HEADS = ["Acme", "Blue", "Cedar", "Delta", "Echo", "Fable", "Granite", "Harbor", "Ionic", "Jade", "Keystone", "Lumen", "Meridian", "Northwind", "Orbit", "Pioneer", "Quantum", "Redwood", "Summit", "Tidal", "Union", "Vertex", "Willow", "Zenith"];
const CO_TAILS = ["Systems", "Labs", "Group", "Partners", "Health", "Logistics", "Capital", "Media", "Works", "Analytics", "Foods", "Energy", "Holdings", "Studio"];

const START = "2022-01-01";
const END = "2026-11-01";

export const saas: DatasetDef = {
  key: "saas-metrics",
  name: "SaaS Revenue & Usage",
  domain: "B2B software",
  description:
    "A B2B SaaS company: accounts, plans, reps, subscriptions with upgrades and churn, monthly invoices, product usage events and support tickets.",
  factHint: "invoices",
  unit: "usage events",
  scales: { small: 1_000_000, medium: 5_000_000, large: 20_000_000, xl: 60_000_000 },
  steps(n) {
    const accounts = Math.max(8_000, Math.round(n / 120));
    const reps = Math.max(40, Math.round(accounts / 450));
    const tickets = Math.round(accounts * 3.5);
    return [
      {
        label: "Geography, industries, plans and features",
        weight: 1,
        sql:
          MACROS +
          geoSql(false) +
          calendarSql({
            start: START,
            end: END,
            growth: 0.38,
            monthly: [1.1, 1.0, 1.08, 1.0, 0.98, 1.02, 0.86, 0.84, 1.04, 1.06, 1.02, 1.12],
            weekday: [1, 1, 1, 1, 1, 0.9, 0.9]
          }) +
          `
CREATE TABLE industries (id INTEGER PRIMARY KEY, name VARCHAR NOT NULL, sector VARCHAR NOT NULL);
INSERT INTO industries VALUES ${INDUSTRIES.map((x, i) => `(${i + 1}, '${x[0]}', '${x[1]}')`).join(", ")};
CREATE TABLE plans (id INTEGER PRIMARY KEY, name VARCHAR NOT NULL, tier VARCHAR NOT NULL, price_per_seat DECIMAL(10, 2) NOT NULL, min_seats INTEGER NOT NULL);
INSERT INTO plans VALUES (1, 'Starter', 'Self-serve', 12, 1), (2, 'Team', 'Self-serve', 25, 3), (3, 'Business', 'Sales-led', 45, 10), (4, 'Enterprise', 'Sales-led', 78, 50), (5, 'Enterprise Plus', 'Sales-led', 110, 200);
CREATE TABLE features (id INTEGER PRIMARY KEY, name VARCHAR NOT NULL, module VARCHAR NOT NULL);
INSERT INTO features VALUES ${FEATURES.map((x, i) => `(${i + 1}, '${x[0]}', '${x[1]}')`).join(", ")};
CREATE TABLE sales_reps (id INTEGER PRIMARY KEY, name VARCHAR NOT NULL, team VARCHAR NOT NULL, region_id INTEGER NOT NULL REFERENCES regions(id), hired_on DATE NOT NULL);
INSERT INTO sales_reps
SELECT i, person(i + 5000), wpick(['SMB', 'Mid-market', 'Enterprise'], ${cum([45, 35, 20])}, u(i, 71)),
  1 + floor(u(i, 72) * 5)::INTEGER, DATE '2018-01-01' + floor(u(i, 73) * 3000)::INTEGER
FROM range(1, ${reps + 1}) t(i);
`
      },
      {
        label: `Accounts (${accounts.toLocaleString("en-US")})`,
        weight: 2,
        sql: `
CREATE TABLE accounts (
  id INTEGER PRIMARY KEY, name VARCHAR NOT NULL, industry_id INTEGER NOT NULL REFERENCES industries(id),
  country_id INTEGER NOT NULL REFERENCES countries(id), sales_rep_id INTEGER NOT NULL REFERENCES sales_reps(id),
  employee_band VARCHAR NOT NULL, acquisition_channel VARCHAR NOT NULL, created_on DATE NOT NULL
);
INSERT INTO accounts
WITH b AS (SELECT i AS id, u(i, 81) x1, u(i, 82) x2 FROM range(1, ${accounts + 1}) t(i)),
d AS (SELECT b.*, c.d FROM b ASOF JOIN cal c ON b.x1 >= c.cum_lo),
g AS (SELECT d.*, cw.country_id FROM d ASOF JOIN country_w cw ON d.x2 >= cw.cum_lo)
SELECT id,
  (${list(CO_HEADS)})[1 + id % ${CO_HEADS.length}] || ' ' || (${list(CO_TAILS)})[1 + (id // ${CO_HEADS.length}) % ${CO_TAILS.length}] || CASE WHEN id > ${CO_HEADS.length * CO_TAILS.length} THEN ' ' || (id // ${CO_HEADS.length * CO_TAILS.length})::VARCHAR ELSE '' END,
  1 + floor(u(id, 83) * ${INDUSTRIES.length})::INTEGER, country_id, 1 + floor(u(id, 84) * ${reps})::INTEGER,
  wpick(['1–10', '11–50', '51–200', '201–1,000', '1,001–5,000', '5,000+'], ${cum([30, 28, 20, 12, 6, 4])}, u(id, 85)),
  wpick(['Organic search', 'Paid search', 'Referral', 'Outbound', 'Partner', 'Events'], ${cum([28, 20, 14, 18, 12, 8])}, u(id, 86)),
  d
FROM g;

CREATE OR REPLACE TEMP TABLE acct AS
SELECT a.id, a.created_on, a.employee_band,
  CASE a.employee_band WHEN '1–10' THEN 1 WHEN '11–50' THEN 2 WHEN '51–200' THEN 3 WHEN '201–1,000' THEN 3 WHEN '1,001–5,000' THEN 4 ELSE 5 END AS plan_id,
  CASE a.employee_band WHEN '1–10' THEN 4 WHEN '11–50' THEN 18 WHEN '51–200' THEN 60 WHEN '201–1,000' THEN 180 WHEN '1,001–5,000' THEN 450 ELSE 1400 END * (0.4 + u(a.id, 87)) AS seats0,
  CASE WHEN u(a.id, 88) < 0.32 THEN a.created_on + CAST(90 + floor(u(a.id, 89) * 600) AS INTEGER) END AS upgrade_on,
  CASE WHEN u(a.id, 90) < CASE WHEN a.employee_band IN ('1–10', '11–50') THEN 0.45 ELSE 0.18 END
       THEN a.created_on + CAST(60 + floor(-ln(1 - u(a.id, 91)) * 420) AS INTEGER) END AS churn_on
FROM accounts a;
`
      },
      {
        label: "Subscriptions and invoices",
        weight: 4,
        sql: `
CREATE TABLE subscriptions AS
WITH s AS (
  SELECT id AS account_id, 1 AS seq, plan_id, created_on AS started_on,
    least(COALESCE(CASE WHEN upgrade_on < COALESCE(churn_on, DATE '9999-12-31') THEN upgrade_on END, churn_on), COALESCE(churn_on, DATE '9999-12-31')) AS ended_on,
    seats0 AS seats, upgrade_on
  FROM acct
  UNION ALL
  SELECT id, 2, least(plan_id + 1, 5), upgrade_on, churn_on, seats0 * (1.4 + u(id, 92)), NULL
  FROM acct WHERE upgrade_on IS NOT NULL AND upgrade_on < COALESCE(churn_on, DATE '9999-12-31')
)
SELECT CAST(row_number() OVER (ORDER BY account_id, seq) AS INTEGER) AS id, account_id, s.plan_id,
  started_on,
  CASE WHEN ended_on < DATE '${END}' THEN ended_on END AS ended_on,
  CASE WHEN ended_on < DATE '${END}' THEN CASE WHEN seq = 1 AND ended_on = s.upgrade_on THEN 'Upgraded' ELSE 'Churned' END ELSE 'Active' END AS status,
  wpick(['Monthly', 'Annual'], CASE WHEN s.plan_id <= 2 THEN [0.7, 1.0] ELSE [0.2, 1.0] END, u(account_id * 10 + seq, 93)) AS billing_interval,
  CAST(greatest(p.min_seats, round(seats)) AS INTEGER) AS seats,
  CAST(round(greatest(p.min_seats, round(seats)) * p.price_per_seat * (0.8 + 0.2 * u(account_id, 94)), 2) AS DECIMAL(14, 2)) AS mrr
FROM s JOIN plans p ON p.id = s.plan_id
WHERE started_on < DATE '${END}';

CREATE TABLE invoices AS
WITH m AS (
  SELECT s.id AS subscription_id, s.account_id, s.plan_id, s.mrr, s.billing_interval,
    CAST(unnest(generate_series(s.started_on, COALESCE(s.ended_on, DATE '${END}') - 1, INTERVAL 1 MONTH)) AS DATE) AS issued_on
  FROM subscriptions s
), k AS (
  SELECT m.*, row_number() OVER (PARTITION BY subscription_id ORDER BY issued_on) - 1 AS k FROM m
)
SELECT CAST(row_number() OVER (ORDER BY issued_on, subscription_id) AS BIGINT) AS id,
  'INV-' || lpad(row_number() OVER (ORDER BY issued_on, subscription_id)::VARCHAR, 9, '0') AS invoice_number,
  subscription_id, account_id, plan_id, issued_on, issued_on + 30 AS due_on,
  CASE WHEN wpick(['paid', 'late', 'open', 'void'], ${cum([88, 8, 3, 1])}, u(subscription_id * 1000 + k, 95)) = 'paid' THEN issued_on + CAST(floor(u(subscription_id, k) * 25) AS INTEGER)
       WHEN wpick(['paid', 'late', 'open', 'void'], ${cum([88, 8, 3, 1])}, u(subscription_id * 1000 + k, 95)) = 'late' THEN issued_on + CAST(31 + floor(u(subscription_id, k) * 50) AS INTEGER) END AS paid_on,
  CAST(mrr * CASE WHEN billing_interval = 'Annual' THEN 12 * 0.85 ELSE 1 END AS DECIMAL(14, 2)) AS amount,
  CASE wpick(['paid', 'late', 'open', 'void'], ${cum([88, 8, 3, 1])}, u(subscription_id * 1000 + k, 95)) WHEN 'paid' THEN 'Paid' WHEN 'late' THEN 'Paid late' WHEN 'open' THEN 'Overdue' ELSE 'Void' END AS status
FROM k
WHERE billing_interval = 'Monthly' OR k % 12 = 0;
`
      },
      {
        label: `Usage events (~${n.toLocaleString("en-US")})`,
        weight: 14,
        sql: `
CREATE OR REPLACE TEMP TABLE acct_w AS
SELECT id AS account_id, created_on, COALESCE(churn_on, DATE '${END}') AS active_until, w,
  (SUM(w) OVER (ORDER BY id) - w) / SUM(w) OVER () AS cum_lo
FROM (SELECT id, created_on, churn_on, sqrt(seats0) * datediff('day', created_on, least(COALESCE(churn_on, DATE '${END}'), DATE '${END}')) AS w FROM acct)
WHERE w > 0;

CREATE TABLE usage_events AS
WITH b AS (SELECT i AS id, u(i, 101) x FROM range(1, ${n + 1}) t(i)),
a AS (SELECT b.id, aw.account_id, aw.created_on, aw.active_until FROM b ASOF JOIN acct_w aw ON b.x >= aw.cum_lo),
t AS (
  SELECT a.*, a.created_on + CAST(floor(pow(u(a.id, 102), 0.8) * datediff('day', a.created_on, least(a.active_until, DATE '${END}') - 1)) AS INTEGER) AS event_date
  FROM a
)
SELECT CAST(id AS BIGINT) AS id, account_id,
  wpick(${list(FEATURES.map((_, i) => i + 1))}, ${cum([22, 14, 6, 5, 9, 7, 8, 3, 6, 5, 4, 3, 1, 1, 1, 1, 3, 2])}, u(id, 103)) AS feature_id,
  event_date + to_seconds((6 * 3600 + floor(u(id, 104) * 15 * 3600))::BIGINT) AS occurred_at,
  event_date,
  wpick(['Web', 'Desktop', 'iOS', 'Android', 'API'], ${cum([55, 12, 13, 9, 11])}, u(id, 105)) AS platform,
  CAST(1 + floor(u(id, 106) * 40) AS INTEGER) AS user_number,
  CAST(floor(400 + -ln(1 - u(id, 107)) * 9000) AS INTEGER) AS duration_ms,
  u(id, 108) < 0.012 AS errored
FROM t;
`
      },
      {
        label: `Support tickets (${tickets.toLocaleString("en-US")})`,
        weight: 1,
        sql: `
CREATE TABLE support_tickets AS
WITH b AS (SELECT i AS id, u(i, 111) x FROM range(1, ${tickets + 1}) t(i)),
a AS (SELECT b.id, aw.account_id, aw.created_on, aw.active_until FROM b ASOF JOIN acct_w aw ON b.x >= aw.cum_lo)
SELECT CAST(id AS BIGINT) AS id, account_id,
  (created_on + CAST(floor(u(id, 112) * datediff('day', created_on, least(active_until, DATE '${END}') - 1)) AS INTEGER)) + to_seconds(CAST(floor(u(id, 113) * 86400) AS BIGINT)) AS opened_at,
  wpick(['Email', 'Chat', 'Phone', 'Portal'], ${cum([35, 40, 10, 15])}, u(id, 114)) AS channel,
  wpick(['Low', 'Normal', 'High', 'Urgent'], ${cum([30, 48, 17, 5])}, u(id, 115)) AS priority,
  wpick(['How-to', 'Bug', 'Billing', 'Integrations', 'Access & SSO', 'Feature request', 'Performance'], ${cum([30, 20, 12, 12, 10, 10, 6])}, u(id, 116)) AS category,
  CAST(round(2 + -ln(1 - u(id, 117)) * 95) AS INTEGER) AS first_response_minutes,
  round(0.3 + -ln(1 - u(id, 118)) * 20, 1) AS resolution_hours,
  CASE WHEN u(id, 119) < 0.6 THEN CAST(least(5, greatest(1, round(4.3 + (u(id, 120) - 0.75) * 4))) AS INTEGER) END AS csat_score
FROM a;
`
      }
    ];
  }
};
