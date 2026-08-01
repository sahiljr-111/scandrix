ALTER TABLE `target_databases`
  ADD COLUMN `aws_region` VARCHAR(64) NULL,
  ADD COLUMN `rds_resource_type` ENUM('DB_INSTANCE', 'AURORA_CLUSTER') NULL,
  ADD COLUMN `rds_db_instance_identifier` VARCHAR(255) NULL,
  ADD COLUMN `rds_db_cluster_identifier` VARCHAR(255) NULL,
  ADD COLUMN `rds_instance_identifier_for_health` VARCHAR(255) NULL;
