BEGIN;

-- A job that exists is booked. C1 (20260708120000) added appointments.status with no
-- default and backfilled it once; every appointment written since by
-- write_appointment_serialized (approved bookings, the one booking path) has had a
-- NULL status. Job progress (team_job_progress) only starts from 'booked' or
-- 'confirmed', and the team screen offers no next step for NULL, so a booked job
-- could never be checked in or recorded as completed.
--
-- Same rule as the C1 backfill: confirmed when it was confirmed, else booked. Never
-- a later state; completion is still only recorded by an explicit, audited step.
ALTER TABLE public.appointments ALTER COLUMN status SET DEFAULT 'booked';

UPDATE public.appointments
SET status = CASE WHEN confirmed_at IS NOT NULL THEN 'confirmed'::public.job_status ELSE 'booked' END
WHERE status IS NULL;

COMMIT;
