using System.Text;
using System.Text.RegularExpressions;
using SwitchYard.Service.Models;

namespace SwitchYard.Service.Services;

/// <summary>Identifies the five-service family explicitly requested in a batch, for memory scope and validation.</summary>
public static class HighSpeedProcessBatch
{
    private static readonly string[] Scenarios = ["停站通过", "不停站通过", "立即折返", "出入段始发", "出入段终到"];
    private const string Station = @"(?:高铁(?:车)?站?|高速铁路(?:车站)?)";
    private const string Five = @"[5五]\s*(?:种|类|大)";
    private const string Modifiers = @"(?:\s|的|全部|全套|典型|常见|标准|基本|列车|客运)*";
    private const string Family = @"(?:作业|列车)(?:情形|情况|场景|类型|类别)";
    private const string StandardSet = "(?:" + Station + Modifiers + Five + "|" + Five + Modifiers + Station + ")" + Modifiers + Family;

    public static bool IsStandardSetRequested(string description)
    {
        var text = description.Normalize(NormalizationForm.FormKC);
        var family = Regex.Match(text, StandardSet, RegexOptions.CultureInvariant | RegexOptions.NonBacktracking);
        if (!family.Success) return false;
        if (family.Index > 0 && "5五".Contains(family.Value[0]) && "0123456789一二两三四五六七八九十百千".Contains(text[family.Index - 1])) return false;
        if (Regex.IsMatch(text[..family.Index], @"(?:不必|无需|不要|不需要)(?:为本站)?(?:生成|编排|设计|提供)?\s*$")) return false;
        return !SelectsSubset(text[(family.Index + family.Length)..]);
    }

    internal static bool SelectsSubset(string remainder) => Regex.IsMatch(remainder,
        @"^[\s，,]*(?:之中|其中|当中|[中里])?[\s，,]*(?:(?:仅|只)(?:需|要)?\s*(?:选|生成|编排|设计|给出)|选择|选取|挑选|选[一二两三四1-4])");

    public static bool IsOnlyStandardSetRequested(string description) => Regex.IsMatch(
        description.Normalize(NormalizationForm.FormKC),
        @"\A(?:\s|我想|我希望|请|帮我|一次性?|分别|生成|编排|设计|列出|给出|以下|全部|这)*" + StandardSet +
        @"(?:的?作业过程|的?模板|的?编排)?(?:[，,。\s]*(?:各|每种|每类)(?:生成|编排|设计|给出)?\s*[一1]\s*(?:份|个|套)(?:作业过程|模板|编排)?)?[.。！!\s]*\z",
        RegexOptions.CultureInvariant | RegexOptions.NonBacktracking);

    public static string? ScenarioFromName(string? name)
    {
        if (string.IsNullOrWhiteSpace(name)) return null;
        // 不停站通过 contains 停站通过; tokenize complete scenario names before checking for ambiguity.
        var names = Regex.Matches(name, "不停站通过|停站通过|立即折返|出入段始发|出入段终到")
            .Select(m => m.Value).Distinct(StringComparer.Ordinal).ToArray();
        return names.Length == 1 ? names[0] : null;
    }

    public static bool IsScenario(string scenario) => Scenarios.Contains(scenario, StringComparer.Ordinal);

    public static string[] MissingScenarios(IEnumerable<ProcessAgentBatchItem> items) =>
        Scenarios.Except(items.Select(item => ScenarioFromName(item.Intent.Name)).OfType<string>(), StringComparer.Ordinal).ToArray();
}
