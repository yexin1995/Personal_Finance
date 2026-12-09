ALTER TABLE asset_items ADD COLUMN quantity_grams TEXT CHECK(quantity_grams IS NULL OR quantity_grams GLOB '[0-9]*');
ALTER TABLE asset_snapshot_items ADD COLUMN quantity_grams TEXT CHECK(quantity_grams IS NULL OR quantity_grams GLOB '[0-9]*');
