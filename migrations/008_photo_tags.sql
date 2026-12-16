-- Milestone 5: compass and photo tags.
ALTER TABLE plot_media
  ADD COLUMN heading_deg NUMERIC(5, 1) CHECK (heading_deg >= 0 AND heading_deg < 360),
  ADD COLUMN heading_true_north BOOLEAN,
  ADD COLUMN heading_accuracy SMALLINT CHECK (heading_accuracy BETWEEN 0 AND 3),
  ADD COLUMN altitude_m NUMERIC(7, 1),
  -- Distance between the GPS position in the uploaded file's own EXIF and the position the app sent.
  ADD COLUMN exif_gps_delta_m NUMERIC(9, 1);
