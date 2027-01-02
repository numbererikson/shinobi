-- The owner's order of the apps (plugin modules) in the sidebar and on
-- Settings → Modules. NULL = not placed: such a module comes after the placed
-- ones, in the order its plugin asks for (registerPage order), then by title.
ALTER TABLE modules ADD COLUMN position INTEGER;
