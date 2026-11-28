using System.Text.RegularExpressions;
using SwitchYard.Service.Models;

namespace SwitchYard.Service.Services;

/// <summary>Only explicit declarations about the station under review can select station-specific memories.</summary>
public static class ProcessAgentStationType
{
    private const string Station = @"(?:本站|本车站|当前车站|当前站场|本次作业的车站|这座车站|这个车站|这里|车站类型|站型|this station|the current station|station type)";
    private const string HighSpeed = @"(?:高铁(?:车)?站|高速铁路(?:车)?站|high[- ]speed(?: rail(?:way)?)? station)";
    private const string District = @"(?:(?:普速(?:铁路)?)?区段站|(?:district|section)(?: rail(?:way)?)? station)";
    private const string Other = @"(?:普铁(?:车)?站|普速(?:铁路)?(?:车)?站|普通(?:铁路)?(?:车)?站|非高铁站|conventional(?: rail(?:way)?)? station)";
    private const string Type = "(?:(?<high>" + HighSpeed + ")|(?<district>" + District + ")|(?<other>" + Other + "))";
    private const RegexOptions Options = RegexOptions.IgnoreCase | RegexOptions.CultureInvariant;
    private static readonly Regex Declaration = new(
        @"^(?:(?:更正|确认|补充说明)\s*[:：]?\s*)?(?:(?:" + Station + @")\s*(?<negative>并非|不是|不属于|is not)?\s*(?:是|为|属于|[:：]|is)?\s*|这是|(?:请)?(?:为|在|针对))?(?:一[个座]|某|an?\s+)?"
        + Type + @"(?=$|\s|[:：]|内|有一列|办理|编排|安排|组织|设计|作业|列车|停站|通过|上行|下行|立即折返|始发|终到|的(?:列车|作业|上行|下行|一列))", Options);
    // A task can name its station directly, e.g. “请帮我生成区段站的无调中转作业”.
    private static readonly Regex DistrictTask = new(
        @"^(?:请(?:帮我)?|帮我|我想要?)?\s*(?:为|在|针对)?\s*(?:生成|编排|设计|安排|列出)?\s*(?:一[个份套座]|某)?\s*" +
        @"(?<district>" + District + @")(?=的?(?:办理|生成|货物|货运|货车|旅客|客运|客车|无调|有调|中转|改编|解体|编组|到达|出发|摘挂|直通|直达|调车|机车|典型|常见|全部|各类|[一二两三四五六七八九十\d]+[种类项]|作业|列车))", Options);
    private static readonly Regex Unconfirmed = new(
        @"[?？]|是否|是不是|请问|还是|或者|不确定|不清楚|未知|不详|待定|待确认|(?:未|没有?)(?:确定|确认|明确)|可能|假设|假如|如果|的话|\b(?:maybe|if|or|unsure|uncertain|unknown)\b", Options);
    private static readonly Regex TypeQuestion = new(
        @"^(?:请(?:问|确认)\s*[,，]?\s*)?(?:(?:" + Station + @"|该站)\s*)?(?:(?:是否(?:为|是)?|是不是|是|属于|为)?\s*" + Type + @"\s*(?:吗|么)?|(?:是)?(?:什么|哪种|哪类)(?:车站|站|类型)?|(?:是什么)?)[？?。！!]*$", Options);
    private static readonly Regex EnglishTypeQuestion = new(
        @"^(?:is (?:this|the current) station (?:an? )?" + Type + @"|what (?:is the station type|type of station is this))[?!.]*$", Options);
    private static readonly Regex ExactType = new(@"^(?:是|属于|an?\s+)?" + Type + @"[。.!！]*$", Options);
    private static readonly Regex OtherStation = new(@"(?:邻站|上一?站|下一?站|外站|另一(?:个|座)?车站|其他车站|neighbou?ring station|next station|previous station)", Options);
    private static readonly Regex StationSubject = new(Station, Options);
    private static readonly Regex Yes = new(@"^(?:是的?|对的?|没错|yes)[。.!！]*$", Options);
    private static readonly Regex No = new(@"^(?:不(?:是|对)|否|no)[。.!！]*$", Options);

    public static string? Resolve(GenerateAgentDraftRequest request, string? fallback = null)
    {
        if (request.StationType != null) return request.StationType;
        foreach (var answer in request.Answers.AsEnumerable().Reverse())
        {
            var parts = answer.Split('\n', 2, StringSplitOptions.TrimEntries);
            var reply = parts[^1];
            if (parts.Length == 2)
            {
                // The UI serializes "question\nanswer". A question alone never confirms its premise.
                var question = TypeQuestion.Match(parts[0]);
                if (!question.Success) question = EnglishTypeQuestion.Match(parts[0]);
                if (question.Success)
                {
                    var exact = ExactType.Match(reply);
                    if (exact.Success) return PositiveType(exact);
                    if (Unconfirmed.IsMatch(reply)) return null;
                    if (question.Groups["high"].Success || question.Groups["district"].Success || question.Groups["other"].Success)
                    {
                        if (Yes.IsMatch(reply)) return PositiveType(question);
                        if (No.IsMatch(reply)) return question.Groups["high"].Success ? "other" : null;
                    }
                }
                else if (ExactType.IsMatch(reply) && (!StationSubject.IsMatch(parts[0]) || OtherStation.IsMatch(parts[0]))) continue;
            }
            if (Unconfirmed.IsMatch(reply) && StationSubject.IsMatch(reply) && !OtherStation.IsMatch(reply)) return null;
            if (TryDeclaration(reply, out var type)) return type;
        }
        return TryDeclaration(request.Description, out var described) ? described : fallback;
    }

    public static bool IsSupported(string? type) => type is "high-speed" or "district" or "other";

    private static string PositiveType(Match declaration) => declaration.Groups["district"].Success ? "district" :
        declaration.Groups["high"].Success ? "high-speed" : "other";

    private static bool TryDeclaration(string text, out string? type)
    {
        type = null;
        var found = false;
        foreach (var sentence in text.Split(['。', '.', '！', '!', '；', ';', '\n'], StringSplitOptions.TrimEntries))
        {
            if (sentence.Contains('?') || sentence.Contains('？') || sentence.StartsWith("请问")) continue;
            foreach (var clause in sentence.Split(['，', ','], StringSplitOptions.TrimEntries))
            {
                if (Unconfirmed.IsMatch(clause) || OtherStation.IsMatch(clause)) continue;
                var match = Declaration.Match(clause);
                if (!match.Success) match = DistrictTask.Match(clause);
                if (!match.Success) continue;
                // The complement of "ordinary" alone does not establish a high-speed station.
                var current = match.Groups["negative"].Success
                    ? match.Groups["high"].Success ? "other" : null
                    : PositiveType(match);
                if (found && type != current) { type = null; return true; }
                found = true;
                type = current;
            }
        }
        return found;
    }
}
