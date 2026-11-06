using SwitchYard.Capacity;
using SwitchYard.Service.Utils;

namespace SwitchYard.Service.Services;

/// <summary>Scheme-scoped parameter selection. Missing references always resolve to the scheme default.</summary>
public sealed class CalculationParameterSets
{
    public const string InitialDefaultID = "default";
    public const string Scope = "InstanceID=@InstanceID AND StationSchemeID=@StationSchemeID";
    public List<CalculationParameterSet> Sets { get; }
    public string DefaultID => Sets.FirstOrDefault(set => set.IsDefault)?.ID ?? Sets.First().ID;

    public CalculationParameterSets(DBConnector db, string instanceID, string stationSchemeID)
    {
        var parameters = new { InstanceID = instanceID, StationSchemeID = stationSchemeID };
        var query = $"SELECT * FROM calculationparameterset WHERE {Scope} ORDER BY IsDefault DESC, ID";
        Sets = db.Query<CalculationParameterSet>(query, parameters) ?? [];
        if (Sets.Count == 0)
        {
            EnsureDefault(db, instanceID, stationSchemeID);
            // Use a current read if the caller already opened a MySQL snapshot before the scheme lock.
            var suffix = db.HasActiveTransaction && DBConnector.IsMySql(DBConnector.CapacityDatabaseSectionName) ? " FOR UPDATE" : "";
            Sets = db.Query<CalculationParameterSet>(query + suffix, parameters) ?? [];
        }
    }

    public string Resolve(string? requestedID) => Sets.FirstOrDefault(set => set.ID == requestedID?.Trim())?.ID ?? DefaultID;

    // Keep an unassigned train unassigned; occupation generation and solving resolve the current default.
    public string? ResolveSelection(string? requestedID) => string.IsNullOrWhiteSpace(requestedID) ? null : Resolve(requestedID);

    public static void ResolveTrain(DBConnector db, TrainRow train) => train.CalculationParameterSetID =
        new CalculationParameterSets(db, train.InstanceID!, train.StationSchemeID!).ResolveSelection(train.CalculationParameterSetID);

    // May join a caller's write transaction; never commits a transaction owned by that caller.
    public static void EnsureDefault(DBConnector db, string instanceID, string stationSchemeID)
    {
        var ownsTransaction = !db.HasActiveTransaction;
        if (ownsTransaction) db.BeginTransaction();
        try
        {
            var scope = new { InstanceID = instanceID, StationSchemeID = stationSchemeID };
            var suffix = DBConnector.IsMySql(DBConnector.CapacityDatabaseSectionName) ? " FOR UPDATE" : "";
            db.Query<string>("SELECT ID FROM stationscheme WHERE InstanceID=@InstanceID AND ID=@StationSchemeID" + suffix, scope);
            if (!(db.Query<string>($"SELECT ID FROM calculationparameterset WHERE {Scope}" + suffix, scope)?.Any() ?? false))
                db.ExecuteNonQuery("INSERT INTO calculationparameterset(InstanceID,StationSchemeID,ID,Name,IsDefault) VALUES(@InstanceID,@StationSchemeID,@id,@name,1)",
                    new { scope.InstanceID, scope.StationSchemeID, id = SnowflakeIdGenerator.Shared.NextIdString(), name = "默认计算参数" });
            if (ownsTransaction) db.Commit();
        }
        catch
        {
            if (ownsTransaction) db.Rollback();
            throw;
        }
    }
}
