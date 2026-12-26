-- Warning: finish the bookings whose reply was lost first. Without this column nobody knows which
-- Google account has their event.
ALTER TABLE scheduling_requests DROP COLUMN IF EXISTS booking_account_email;
