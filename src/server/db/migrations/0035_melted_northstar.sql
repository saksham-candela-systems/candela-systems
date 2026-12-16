CREATE INDEX "approvals_status_created_at_idx" ON "approvals" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "quote_audit_log_created_at_idx" ON "quote_audit_log" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "quote_audit_log_quote_created_idx" ON "quote_audit_log" USING btree ("quote_id","created_at");--> statement-breakpoint
CREATE INDEX "quotes_sent_at_idx" ON "quotes" USING btree ("sent_at") WHERE sent_at is not null;--> statement-breakpoint
CREATE INDEX "quotes_valid_until_idx" ON "quotes" USING btree ("valid_until") WHERE valid_until is not null;