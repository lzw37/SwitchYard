using SwitchYard.Capacity;

namespace SwitchYard.Service.Services;

/// <summary>Account-local project sharing. Members can edit project data; only owners/admins manage access or delete projects.</summary>
public static class CapacityProjectAccess
{
    public const string TableName = "capacityprojectmember";

    // Startup migration only. Request-time authorization never creates or modifies schemas.
    public static void EnsureSchema(DBConnector db)
    {
        db.ExecuteNonQuery(DBConnector.IsMySql(DBConnector.CapacityDatabaseSectionName)
            ? @"CREATE TABLE IF NOT EXISTS capacityprojectmember (
                InstanceID VARCHAR(50) COLLATE utf8mb4_bin NOT NULL,
                Username VARCHAR(100) COLLATE utf8mb4_bin NOT NULL,
                PRIMARY KEY (InstanceID, Username), INDEX ix_capacityprojectmember_username (Username, InstanceID)
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin"
            : @"CREATE TABLE IF NOT EXISTS capacityprojectmember (
                InstanceID TEXT NOT NULL, Username TEXT NOT NULL COLLATE BINARY,
                PRIMARY KEY (InstanceID, Username));
                CREATE INDEX IF NOT EXISTS ix_capacityprojectmember_username ON capacityprojectmember (Username, InstanceID)");
    }

    public static bool CanReadWrite(DBConnector db, string instanceID, string? username, bool isAdmin = false)
    {
        if (string.IsNullOrWhiteSpace(instanceID) || string.IsNullOrWhiteSpace(username)) return false;
        var project = Find(db, instanceID);
        if (project is null) return false;
        if (isAdmin || string.Equals(project.Owner, username, StringComparison.Ordinal)) return true;
        return (db.Query<long>("SELECT COUNT(*) FROM capacityprojectmember WHERE InstanceID=@instanceID AND Username=@username",
            new { instanceID, username })?.SingleOrDefault() ?? 0) > 0;
    }

    public static bool CanManage(DBConnector db, string instanceID, string? username, bool isAdmin = false)
    {
        if (string.IsNullOrWhiteSpace(instanceID) || string.IsNullOrWhiteSpace(username)) return false;
        var project = Find(db, instanceID);
        return project is not null && (isAdmin || string.Equals(project.Owner, username, StringComparison.Ordinal));
    }

    private static CapacityInstance? Find(DBConnector db, string instanceID) =>
        db.Query<CapacityInstance>("SELECT ID, Owner FROM capacityinstance WHERE ID=@instanceID", new { instanceID })?.SingleOrDefault();
}
