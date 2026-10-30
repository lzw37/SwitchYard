namespace SwitchYard.Service.Services;

/// <summary>Retires the legacy template library without deleting generated trains or movements.</summary>
public static class TrainTemplateRemovalMigration
{
    public static void Apply(DBConnector db)
    {
        var mysql = DBConnector.IsMySql(DBConnector.CapacityDatabaseSectionName);
        // SQLite supports transactional DDL. MySQL commits DDL implicitly, so every
        // individual step must also be safe to retry after an interrupted upgrade.
        if (!mysql) db.BeginTransaction();
        try
        {
            db.ExecuteNonQuery("DROP TABLE IF EXISTS `movementtemplate`");
            db.ExecuteNonQuery("DROP TABLE IF EXISTS `traintemplate`");
            foreach (var table in new[] { "train", "movement" })
            {
                var hasColumn = mysql
                    ? (db.Query<int>("SELECT COUNT(*) FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name=@table AND column_name='TrainTemplateID'", new { table })?.Single() ?? 0) > 0
                    : (db.Query<ColumnRow>($"PRAGMA table_info(`{table}`)") ?? []).Any(column => string.Equals(column.Name, "TrainTemplateID", StringComparison.OrdinalIgnoreCase));
                if (hasColumn) db.ExecuteNonQuery($"ALTER TABLE `{table}` DROP COLUMN `TrainTemplateID`");
            }
            if (!mysql) db.Commit();
        }
        catch
        {
            if (!mysql) db.Rollback();
            throw;
        }
    }

    private sealed class ColumnRow { public string Name { get; set; } = ""; }
}
