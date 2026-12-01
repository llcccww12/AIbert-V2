ALTER TABLE video_inputs
    DROP CONSTRAINT video_inputs_mime_type_check,
    DROP CONSTRAINT video_inputs_width_check,
    DROP CONSTRAINT video_inputs_height_check,
    ADD CONSTRAINT video_inputs_mime_type_check CHECK (mime_type IN ('image/png', 'image/jpeg', 'audio/wav', 'audio/mpeg', 'video/mp4')),
    ADD CONSTRAINT video_inputs_dimensions_check CHECK (
        (mime_type IN ('image/png', 'image/jpeg', 'video/mp4') AND width > 0 AND height > 0) OR
        (mime_type IN ('audio/wav', 'audio/mpeg') AND width = 0 AND height = 0)
    );

ALTER TABLE video_job_inputs
    ADD COLUMN download_token_hash text,
    ADD COLUMN download_expires_at timestamptz;

CREATE UNIQUE INDEX video_job_inputs_download_token_idx ON video_job_inputs(download_token_hash)
    WHERE download_token_hash IS NOT NULL;
