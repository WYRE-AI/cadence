ALTER TABLE "calendar_accounts" ADD CONSTRAINT "calendar_accounts_user_provider_uq" UNIQUE ("user_id", "provider");
