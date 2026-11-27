namespace SwitchYard.Service.Services;

/// <summary>Startup-only additive migration; existing scheme documents and revisions are untouched.</summary>
public static class SketchLayoutAccessMigration
{
    public const string TableName = "sketchlayoutschememember";

    public static void EnsureSchema(DBConnector db)
    {
        db.ExecuteNonQuery(DBConnector.IsMySql(DBConnector.SketchLayoutDatabaseSectionName)
            ? @"CREATE TABLE IF NOT EXISTS sketchlayoutschememember (
                SchemeID VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
                UserID VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
                PRIMARY KEY (SchemeID,UserID),
                INDEX ix_sketchlayoutschememember_user (UserID,SchemeID),
                FOREIGN KEY (SchemeID) REFERENCES sketchlayoutscheme(Id) ON DELETE CASCADE
               ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci"
            : @"CREATE TABLE IF NOT EXISTS sketchlayoutschememember (
                SchemeID TEXT NOT NULL COLLATE BINARY,
                UserID TEXT NOT NULL COLLATE BINARY,
                PRIMARY KEY (SchemeID,UserID),
                FOREIGN KEY (SchemeID) REFERENCES sketchlayoutscheme(Id) ON DELETE CASCADE
               );
               CREATE INDEX IF NOT EXISTS ix_sketchlayoutschememember_user ON sketchlayoutschememember(UserID,SchemeID)");
    }
}
