namespace SwitchYard.Service.Services;

/// <summary>Adds optional presentation metadata without changing any account identity or existing user data.</summary>
public static class UserDisplayNameMigration
{
    public static void Apply(DBConnector db)
    {
        var mysql = DBConnector.IsMySql(DBConnector.HumpDatabaseSectionName);
        var exists = mysql
            ? (db.Query<long>("SELECT COUNT(*) FROM information_schema.columns WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='user' AND COLUMN_NAME='displayname'")?.SingleOrDefault() ?? 0) > 0
            : (db.Query<Column>("PRAGMA table_info(\"user\")") ?? []).Any(column => column.Name.Equals("displayname", StringComparison.OrdinalIgnoreCase));
        if (exists) return;
        db.ExecuteNonQuery(mysql
            ? "ALTER TABLE `user` ADD COLUMN `displayname` VARCHAR(100) CHARACTER SET utf8mb4 NULL"
            : "ALTER TABLE \"user\" ADD COLUMN \"displayname\" TEXT NULL");
    }

    private sealed class Column { public string Name { get; set; } = ""; }
}
