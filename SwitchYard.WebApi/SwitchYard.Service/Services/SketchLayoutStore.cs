using System.Text.Json;
using SwitchYard.SketchLayout;

namespace SwitchYard.Service.Services;

public sealed class SketchLayoutStore
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    private DBConnector Db => DBConnector.GetDBConnector(DBConnector.SketchLayoutDatabaseSectionName);
    public sealed class Row
    {
        public string Id { get; set; } = "";
        public string OwnerId { get; set; } = "";
        public string OwnerName { get; set; } = "";
        public string Name { get; set; } = "";
        public string Description { get; set; } = "";
        public int Revision { get; set; }
        public string CreatedAt { get; set; } = "";
        public string UpdatedAt { get; set; } = "";
        public string DocumentJson { get; set; } = "";
        public SchemeDetail Detail() => new(Id, OwnerId, OwnerName, Revision, CreatedAt, UpdatedAt, JsonSerializer.Deserialize<SketchLayoutScheme>(DocumentJson, Json)!);
        public SchemeSummary Summary() => new(Id, OwnerId, OwnerName, Name, Description, Revision, CreatedAt, UpdatedAt);
    }
    public sealed record MutationResult<T>(int StatusCode, T? Value = default, string? Code = null, string? Message = null);
    private sealed class Account
    {
        public string Id { get; set; } = "";
        public string Name { get; set; } = "";
        public string? DisplayName { get; set; }
    }
    private const string Readable = "(s.OwnerId=@ownerId OR @admin=1 OR EXISTS (SELECT 1 FROM sketchlayoutschememember m WHERE m.SchemeID=s.Id AND m.UserID=@ownerId))";

    public List<SchemeSummary> List(string ownerId, bool admin)
    {
        if (string.IsNullOrWhiteSpace(ownerId)) return [];
        var rows = Db.Query<Row>($"SELECT s.Id,s.OwnerId,s.OwnerName,s.Name,s.Description,s.Revision,s.CreatedAt,s.UpdatedAt FROM sketchlayoutscheme s WHERE {Readable} ORDER BY s.UpdatedAt DESC,s.Id", new { ownerId, admin = admin ? 1 : 0 }) ?? [];
        var accounts = Accounts(rows.Select(row => row.OwnerId));
        return rows.Select(row => Summary(row, ownerId, admin, accounts.GetValueOrDefault(row.OwnerId))).ToList();
    }

    public SchemeDetail? Get(string id, string ownerId, bool admin)
    {
        if (string.IsNullOrWhiteSpace(ownerId)) return null;
        var row = Db.Query<Row>($"SELECT s.* FROM sketchlayoutscheme s WHERE s.Id=@id AND {Readable}", new { id, ownerId, admin = admin ? 1 : 0 })?.FirstOrDefault();
        return row is null ? null : Detail(row, ownerId, admin);
    }

    public SchemeDetail Create(SketchLayoutScheme document, string ownerId, string ownerName)
    {
        Validation.Validate(document);
        document.AnalysisSettings ??= document.ResolveAnalysisSettings();
        var id = Guid.NewGuid().ToString("N"); var now = DateTime.UtcNow.ToString("O");
        Db.ExecuteNonQuery("INSERT INTO sketchlayoutscheme(Id,OwnerId,OwnerName,Name,Description,Revision,CreatedAt,UpdatedAt,DocumentJson) VALUES(@id,@ownerId,@ownerName,@Name,@Description,1,@now,@now,@json)", new { id, ownerId, ownerName, document.Name, document.Description, now, json = JsonSerializer.Serialize(document, Json) });
        return new(id, ownerId, ownerName, 1, now, now, document)
        {
            OwnerDisplayName = Accounts([ownerId]).GetValueOrDefault(ownerId)?.DisplayName,
            CanManage = true,
            CanDelete = true
        };
    }

    // Keep the original store API available to existing callers. Controllers use the result methods below.
    public bool Update(string id, string ownerId, bool admin, SchemeWriteRequest request, string? updatedAt = null)
        => UpdateAuthorized(id, ownerId, admin, request, updatedAt).StatusCode == 200;

    public MutationResult<SchemeDetail> UpdateAuthorized(string id, string ownerId, bool admin, SchemeWriteRequest request, string? updatedAt = null)
        => Mutate<SchemeDetail>(id, ownerId, admin, manage: false, (db, row) =>
        {
            if (row.Revision != request.Revision) return new(409, Message: "方案已被其他窗口修改，请重新加载后再编辑。");
            Validation.Validate(request.Document);
            request.Document.AnalysisSettings ??= request.Document.ResolveAnalysisSettings();
            var json = JsonSerializer.Serialize(request.Document, Json);
            var now = updatedAt ?? DateTime.UtcNow.ToString("O");
            if (db.ExecuteNonQuery("UPDATE sketchlayoutscheme SET Name=@Name,Description=@Description,DocumentJson=@json,Revision=Revision+1,UpdatedAt=@now WHERE Id=@id AND Revision=@Revision",
                new { id, request.Revision, request.Document.Name, request.Document.Description, json, now }) != 1)
                return new(409, Message: "方案已被其他窗口修改，请重新加载后再编辑。");
            row.Name = request.Document.Name;
            row.Description = request.Document.Description;
            row.DocumentJson = json;
            row.Revision++;
            row.UpdatedAt = now;
            return new(200, Detail(row, ownerId, admin));
        });

    public bool Delete(string id, string ownerId, bool admin, int revision)
        => DeleteAuthorized(id, ownerId, admin, revision).StatusCode == 204;

    public MutationResult<bool> DeleteAuthorized(string id, string ownerId, bool admin, int revision)
        => Mutate<bool>(id, ownerId, admin, manage: true, (db, row) =>
        {
            if (row.Revision != revision) return new(409, Message: "方案已更新，请重新加载后再删除。");
            db.ExecuteNonQuery("DELETE FROM sketchlayoutschememember WHERE SchemeID=@id", new { id });
            if (db.ExecuteNonQuery("DELETE FROM sketchlayoutscheme WHERE Id=@id AND Revision=@revision", new { id, revision }) != 1)
                return new(409, Message: "方案已更新，请重新加载后再删除。");
            return new(204, true);
        });

    public MutationResult<List<SchemeMember>> GetMembers(string id, string ownerId, bool admin)
    {
        if (string.IsNullOrWhiteSpace(ownerId)) return new(404);
        var db = Db;
        var row = db.Query<Row>($"SELECT s.Id,s.OwnerId FROM sketchlayoutscheme s WHERE s.Id=@id AND {Readable}", new { id, ownerId, admin = admin ? 1 : 0 })?.FirstOrDefault();
        return row is null ? new(404) : new(200, Members(db, id));
    }

    public MutationResult<List<SchemeMember>> AddMember(string id, string ownerId, bool admin, string username)
        => ChangeMember(id, ownerId, admin, username, add: true);

    public MutationResult<List<SchemeMember>> RemoveMember(string id, string ownerId, bool admin, string username)
        => ChangeMember(id, ownerId, admin, username, add: false);

    private MutationResult<List<SchemeMember>> ChangeMember(string id, string ownerId, bool admin, string username, bool add)
        => Mutate<List<SchemeMember>>(id, ownerId, admin, manage: true, (db, row) =>
        {
            if (string.IsNullOrWhiteSpace(username)) return new(400, Message: "请输入用户名。");
            var member = FindAccount(username.Trim());
            if (member is null) return new(404, Code: "user_not_found", Message: "用户不存在。");
            if (add && string.Equals(row.OwnerId, member.Id, StringComparison.Ordinal))
                return new(400, Code: "project_owner", Message: "所有者已拥有访问权限。");
            if (add)
            {
                var exists = (db.Query<long>("SELECT COUNT(*) FROM sketchlayoutschememember WHERE SchemeID=@id AND UserID=@userId", new { id, userId = member.Id })?.SingleOrDefault() ?? 0) > 0;
                if (!exists && db.ExecuteNonQuery("INSERT INTO sketchlayoutschememember(SchemeID,UserID) VALUES(@id,@userId)", new { id, userId = member.Id }) != 1)
                    throw new InvalidOperationException("Failed to add the shared user.");
            }
            else
                db.ExecuteNonQuery("DELETE FROM sketchlayoutschememember WHERE SchemeID=@id AND UserID=@userId", new { id, userId = member.Id });
            return new(200, Members(db, id));
        });

    public MutationResult<SchemeSummary> SetOwner(string id, string ownerId, bool admin, string username)
        => Mutate<SchemeSummary>(id, ownerId, admin, manage: true, (db, row) =>
        {
            if (string.IsNullOrWhiteSpace(username)) return new(400, Message: "请输入用户名。");
            var owner = FindAccount(username.Trim());
            if (owner is null) return new(404, Code: "user_not_found", Message: "用户不存在。");
            if (!string.Equals(row.OwnerId, owner.Id, StringComparison.Ordinal) || !string.Equals(row.OwnerName, owner.Name, StringComparison.Ordinal))
            {
                // Ownership is independent of the editor revision: a stale editor cannot overwrite it.
                if (db.ExecuteNonQuery("UPDATE sketchlayoutscheme SET OwnerId=@ownerId,OwnerName=@ownerName WHERE Id=@id", new { id, ownerId = owner.Id, ownerName = owner.Name }) != 1)
                    throw new InvalidOperationException("Failed to transfer scheme ownership.");
                row.OwnerId = owner.Id;
                row.OwnerName = owner.Name;
            }
            db.ExecuteNonQuery("DELETE FROM sketchlayoutschememember WHERE SchemeID=@id AND UserID=@userId", new { id, userId = owner.Id });
            return new(200, Summary(row, ownerId, admin, owner));
        });

    private MutationResult<T> Mutate<T>(string id, string ownerId, bool admin, bool manage, Func<DBConnector, Row, MutationResult<T>> action)
    {
        if (string.IsNullOrWhiteSpace(ownerId) || string.IsNullOrWhiteSpace(id)) return new(404);
        var db = Db;
        try
        {
            db.BeginTransaction();
            // Every document/ACL/owner/delete mutation locks the same scheme first. A revoked writer
            // cannot pass an earlier read check and then save after the revocation commits.
            var row = Lock(db, id);
            if (row is null || !CanReadWrite(db, row, ownerId, admin))
            {
                db.Rollback();
                return new(404);
            }
            if (manage && !CanManage(row, ownerId, admin))
            {
                db.Rollback();
                return new(403, Message: "仅所有者或管理员可以管理此方案。");
            }
            var result = action(db, row);
            if (result.StatusCode is >= 200 and < 300) db.Commit(); else db.Rollback();
            return result;
        }
        catch
        {
            db.Rollback();
            throw;
        }
    }

    private static Row? Lock(DBConnector db, string id)
    {
        if (!DBConnector.IsMySql(DBConnector.SketchLayoutDatabaseSectionName))
            db.ExecuteNonQuery("UPDATE sketchlayoutscheme SET Revision=Revision WHERE Id=@id", new { id });
        return db.Query<Row>("SELECT * FROM sketchlayoutscheme WHERE Id=@id" + (DBConnector.IsMySql(DBConnector.SketchLayoutDatabaseSectionName) ? " FOR UPDATE" : ""), new { id })?.FirstOrDefault();
    }

    private static bool CanManage(Row row, string ownerId, bool admin)
        => !string.IsNullOrWhiteSpace(ownerId) && (admin || string.Equals(row.OwnerId, ownerId, StringComparison.Ordinal));

    private static bool CanReadWrite(DBConnector db, Row row, string ownerId, bool admin)
        => CanManage(row, ownerId, admin) || (db.Query<long>("SELECT COUNT(*) FROM sketchlayoutschememember WHERE SchemeID=@id AND UserID=@ownerId", new { id = row.Id, ownerId })?.SingleOrDefault() ?? 0) > 0;

    private static Account? FindAccount(string username)
    {
        var exact = DBConnector.IsMySql() ? "BINARY name=BINARY @username" : "name=@username COLLATE BINARY";
        return DBConnector.GetDBConnector().Query<Account>($"SELECT id,name,displayname FROM user WHERE {exact}", new { username })?
            .FirstOrDefault(account => string.Equals(account.Name, username, StringComparison.Ordinal));
    }

    private static Dictionary<string, Account> Accounts(IEnumerable<string> ids)
    {
        var requested = ids.Where(id => !string.IsNullOrWhiteSpace(id)).ToHashSet(StringComparer.Ordinal);
        var accounts = new Dictionary<string, Account>(StringComparer.Ordinal);
        var db = DBConnector.GetDBConnector();
        foreach (var batch in requested.Chunk(500))
            foreach (var account in db.Query<Account>("SELECT id,name,displayname FROM user WHERE id IN @ids", new { ids = batch }) ?? [])
                if (requested.Contains(account.Id)) accounts[account.Id] = account;
        return accounts;
    }

    private static List<SchemeMember> Members(DBConnector db, string id)
    {
        var ids = db.Query<string>("SELECT UserID FROM sketchlayoutschememember WHERE SchemeID=@id", new { id }) ?? [];
        return Accounts(ids).Values.OrderBy(account => account.Name, StringComparer.Ordinal).Select(account => new SchemeMember(account.Name, account.DisplayName)).ToList();
    }

    private static SchemeSummary Summary(Row row, string ownerId, bool admin, Account? account)
        => row.Summary() with
        {
            OwnerName = account?.Name ?? row.OwnerName,
            OwnerDisplayName = account?.DisplayName,
            CanManage = CanManage(row, ownerId, admin),
            CanDelete = CanManage(row, ownerId, admin)
        };

    private static SchemeDetail Detail(Row row, string ownerId, bool admin)
    {
        var account = Accounts([row.OwnerId]).GetValueOrDefault(row.OwnerId);
        return row.Detail() with
        {
            OwnerName = account?.Name ?? row.OwnerName,
            OwnerDisplayName = account?.DisplayName,
            CanManage = CanManage(row, ownerId, admin),
            CanDelete = CanManage(row, ownerId, admin)
        };
    }
}
