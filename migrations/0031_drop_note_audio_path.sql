-- notes.audio_path came with the initial schema, for voice notes. Shinobi
-- records no audio and has no transcription, so nothing fills it and nothing
-- can play what it names; add_note no longer takes it.
ALTER TABLE notes DROP COLUMN audio_path;
