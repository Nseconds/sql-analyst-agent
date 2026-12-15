"""Build data/olist.db: a compact, read-only SQLite copy of the public Olist e-commerce dataset.

Source: "Brazilian E-Commerce Public Dataset by Olist" (Kaggle), CC BY-NC-SA 4.0, via the GitHub mirror
spdrio/Brazilian-E-Commerce-Public-Dataset-by-Olist. 32-character hash IDs become small integer keys,
review text and zip codes are dropped (not needed, and keeps the file small), and indexes are added on join keys.

    python scripts/build_db.py [path/to/raw_csv_folder]
"""
import sqlite3, sys, urllib.request
from pathlib import Path
import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
RAW = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "data/raw"
BASE = "https://raw.githubusercontent.com/spdrio/Brazilian-E-Commerce-Public-Dataset-by-Olist/master/files/"
FILES = ["olist_customers_dataset", "olist_order_items_dataset", "olist_order_payments_dataset", "olist_order_reviews_dataset",
         "olist_orders_dataset", "olist_products_dataset", "olist_sellers_dataset", "product_category_name_translation"]

RAW.mkdir(parents=True, exist_ok=True)
for f in FILES:
    if not (RAW / f"{f}.csv").exists():
        print("downloading", f)
        urllib.request.urlretrieve(BASE + f + ".csv", RAW / f"{f}.csv")
r = lambda f: pd.read_csv(RAW / f"{f}.csv")

cust, items, pay, rev, orders, prod, sell, tr = (r(f) for f in FILES)

def keymap(series):
    return {k: i + 1 for i, k in enumerate(sorted(series.dropna().unique()))}

# One row per real customer (customer_unique_id); Olist gives each order its own customer_id.
cu = keymap(cust.customer_unique_id)
cust["customer_key"] = cust.customer_unique_id.map(cu)
cid_to_key = dict(zip(cust.customer_id, cust.customer_key))
customers = (cust.drop_duplicates("customer_key")[["customer_key", "customer_city", "customer_state"]]
             .rename(columns={"customer_city": "city", "customer_state": "state"}))

ok = keymap(orders.order_id)
pk = keymap(prod.product_id)
sk = keymap(sell.seller_id)

D = lambda s: pd.to_datetime(s, errors="coerce").dt.strftime("%Y-%m-%d %H:%M:%S")
orders_t = pd.DataFrame({
    "order_key": orders.order_id.map(ok),
    "customer_key": orders.customer_id.map(cid_to_key),
    "status": orders.order_status,
    "purchased_at": D(orders.order_purchase_timestamp),
    "approved_at": D(orders.order_approved_at),
    "shipped_at": D(orders.order_delivered_carrier_date),
    "delivered_at": D(orders.order_delivered_customer_date),
    "estimated_delivery_date": pd.to_datetime(orders.order_estimated_delivery_date).dt.strftime("%Y-%m-%d"),
})

trmap = dict(zip(tr.product_category_name, tr.product_category_name_english))
products = pd.DataFrame({
    "product_key": prod.product_id.map(pk),
    "category": prod.product_category_name.map(lambda c: trmap.get(c, c)).fillna("unknown"),
    "weight_g": prod.product_weight_g,
    "length_cm": prod.product_length_cm, "height_cm": prod.product_height_cm, "width_cm": prod.product_width_cm,
    "photos": prod.product_photos_qty,
})
sellers = pd.DataFrame({"seller_key": sell.seller_id.map(sk), "city": sell.seller_city, "state": sell.seller_state})
order_items = pd.DataFrame({
    "order_key": items.order_id.map(ok), "item_no": items.order_item_id,
    "product_key": items.product_id.map(pk), "seller_key": items.seller_id.map(sk),
    "price": items.price, "freight": items.freight_value,
    "shipping_limit_at": D(items.shipping_limit_date),
})
payments = pd.DataFrame({
    "order_key": pay.order_id.map(ok), "seq": pay.payment_sequential, "type": pay.payment_type,
    "installments": pay.payment_installments, "value": pay.payment_value,
})
# Reviews: score and dates only. Several orders have more than one review; keep them all.
reviews = pd.DataFrame({
    "order_key": rev.order_id.map(ok), "score": rev.review_score,
    "created_date": pd.to_datetime(rev.review_creation_date).dt.strftime("%Y-%m-%d"),
    "has_comment": rev.review_comment_message.notna().astype(int),
})

db = ROOT / "data/olist.db"
db.unlink(missing_ok=True)
con = sqlite3.connect(db)
for name, df in [("customers", customers), ("sellers", sellers), ("products", products), ("orders", orders_t),
                 ("order_items", order_items), ("payments", payments), ("reviews", reviews)]:
    df.to_sql(name, con, index=False)
    print(f"{name:12s} {len(df):>7,} rows")
con.executescript("""
CREATE UNIQUE INDEX ix_customers ON customers(customer_key);
CREATE UNIQUE INDEX ix_sellers ON sellers(seller_key);
CREATE UNIQUE INDEX ix_products ON products(product_key);
CREATE UNIQUE INDEX ix_orders ON orders(order_key);
CREATE INDEX ix_orders_customer ON orders(customer_key);
CREATE INDEX ix_orders_purchased ON orders(purchased_at);
CREATE INDEX ix_items_order ON order_items(order_key);
CREATE INDEX ix_items_product ON order_items(product_key);
CREATE INDEX ix_items_seller ON order_items(seller_key);
CREATE INDEX ix_pay_order ON payments(order_key);
CREATE INDEX ix_rev_order ON reviews(order_key);
ANALYZE;
""")
con.commit()
con.execute("VACUUM")
con.close()
print(f"wrote {db} ({db.stat().st_size/1e6:.1f} MB)")
