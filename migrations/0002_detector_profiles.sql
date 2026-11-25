ALTER TABLE assets ADD COLUMN scanner_config TEXT CHECK (scanner_config IS NULL OR json_valid(scanner_config));
ALTER TABLE assets ADD COLUMN criticality TEXT NOT NULL DEFAULT 'standard' CHECK (criticality IN ('low','standard','critical'));
ALTER TABLE scan_jobs ADD COLUMN detector TEXT;
ALTER TABLE findings ADD COLUMN score INTEGER CHECK (score BETWEEN 0 AND 100);
ALTER TABLE findings ADD COLUMN score_version INTEGER;
ALTER TABLE findings ADD COLUMN score_detail TEXT CHECK (score_detail IS NULL OR json_valid(score_detail));
