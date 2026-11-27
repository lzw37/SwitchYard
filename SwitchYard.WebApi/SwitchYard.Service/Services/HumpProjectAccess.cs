using SwitchYard.Hump;

namespace SwitchYard.Service.Services;

/// <summary>Project members can edit Hump data; ownership and sharing remain owner/admin operations.</summary>
public static class HumpProjectAccess
{
    public const string TableName = "humpprojectmember";

    public static void EnsureSchema(DBConnector db)
    {
        db.ExecuteNonQuery(DBConnector.IsMySql(DBConnector.HumpDatabaseSectionName)
            ? @"CREATE TABLE IF NOT EXISTS humpprojectmember (
                InstanceID VARCHAR(50) COLLATE utf8mb4_bin NOT NULL,
                Username VARCHAR(100) COLLATE utf8mb4_bin NOT NULL,
                PRIMARY KEY (InstanceID, Username), INDEX ix_humpprojectmember_username (Username, InstanceID)
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin"
            : @"CREATE TABLE IF NOT EXISTS humpprojectmember (
                InstanceID TEXT NOT NULL, Username TEXT NOT NULL COLLATE BINARY,
                PRIMARY KEY (InstanceID, Username));
                CREATE INDEX IF NOT EXISTS ix_humpprojectmember_username ON humpprojectmember (Username, InstanceID)");
    }

    public static bool CanReadWrite(DBConnector db, string instanceID, string? username, bool isAdmin = false)
    {
        if (string.IsNullOrWhiteSpace(instanceID) || string.IsNullOrWhiteSpace(username)) return false;
        var project = Find(db, instanceID);
        if (project is null) return false;
        if (isAdmin || string.Equals(project.Owner, username, StringComparison.Ordinal)) return true;
        return (db.Query<long>("SELECT COUNT(*) FROM humpprojectmember WHERE InstanceID=@instanceID AND Username=@username",
            new { instanceID, username })?.SingleOrDefault() ?? 0) > 0;
    }

    public static bool CanManage(DBConnector db, string instanceID, string? username, bool isAdmin = false)
    {
        if (string.IsNullOrWhiteSpace(instanceID) || string.IsNullOrWhiteSpace(username)) return false;
        var project = Find(db, instanceID);
        return project is not null && (isAdmin || string.Equals(project.Owner, username, StringComparison.Ordinal));
    }

    private static HumpInstance? Find(DBConnector db, string instanceID) =>
        db.Query<HumpInstance>("SELECT ID, Owner FROM humpinstance WHERE ID=@instanceID", new { instanceID })?.SingleOrDefault();
}
