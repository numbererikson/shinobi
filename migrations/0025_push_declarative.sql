-- Declarative Web Push: some browsers (Safari on iPhone) can show a push by
-- themselves. A classic push there waits until the system starts the
-- dashboard's service worker, which can take hours; a declarative one is on
-- screen at once. It needs the full address to open when it is tapped, which
-- only the device knows: the address it uses the dashboard under. NULL = the
-- service worker shows the notifications of this device.
ALTER TABLE push_subscriptions ADD COLUMN declarative_origin TEXT;

-- A browser that shows a push by itself never says so to the server. How many
-- of the devices whose push service accepted the notification are able to
-- confirm it; NULL = sent by a version where every device was.
ALTER TABLE notifications ADD COLUMN devices_confirming INTEGER;
