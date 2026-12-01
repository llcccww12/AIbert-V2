ALTER TABLE video_job_inputs
    DROP COLUMN download_token_hash,
    DROP COLUMN download_expires_at;

ALTER TABLE video_inputs
    DROP CONSTRAINT video_inputs_dimensions_check,
    DROP CONSTRAINT video_inputs_mime_type_check,
    ADD CONSTRAINT video_inputs_mime_type_check CHECK (mime_type IN ('image/png', 'image/jpeg')),
    ADD CONSTRAINT video_inputs_width_check CHECK (width > 0),
    ADD CONSTRAINT video_inputs_height_check CHECK (height > 0);
