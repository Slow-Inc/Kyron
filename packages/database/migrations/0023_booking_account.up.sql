-- The Google account in which an event of this request may exist. KYRON sets it right before it asks
-- Google to create the event, so a lost reply is only looked for in that account.
ALTER TABLE scheduling_requests ADD COLUMN IF NOT EXISTS booking_account_email text;
