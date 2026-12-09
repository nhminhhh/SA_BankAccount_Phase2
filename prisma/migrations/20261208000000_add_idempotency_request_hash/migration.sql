BEGIN;

ALTER TABLE "transfers"
    ADD COLUMN "request_hash" VARCHAR(64);

ALTER TABLE "financial_transactions"
    ADD COLUMN "idempotency_key" VARCHAR(128),
    ADD COLUMN "request_hash" VARCHAR(64);

CREATE UNIQUE INDEX "financial_transactions_account_id_idempotency_key_key"
    ON "financial_transactions"("account_id", "idempotency_key");

ALTER TABLE "transfers"
    ADD CONSTRAINT "transfers_request_hash_format_check"
    CHECK ("request_hash" IS NULL OR "request_hash" ~ '^[0-9a-f]{64}$');

ALTER TABLE "financial_transactions"
    ADD CONSTRAINT "financial_transactions_idempotency_pair_check"
    CHECK (("idempotency_key" IS NULL) = ("request_hash" IS NULL)),
    ADD CONSTRAINT "financial_transactions_request_hash_format_check"
    CHECK ("request_hash" IS NULL OR "request_hash" ~ '^[0-9a-f]{64}$');

COMMIT;
