using System.Buffers;
using System.Text;
using System.Text.Json;
using SwitchYard.Service.Models;

namespace SwitchYard.Service.Services;

/// <summary>Reads complete top-level processes array members from successive public model output deltas.</summary>
public sealed class ProcessAgentBatchPreviewReader
{
    public ProcessAgentBatchPreviewReader() { }

    // Existing v1 hosts may still pass the request's source phrases.
    public ProcessAgentBatchPreviewReader(IReadOnlyList<string> originals) : this() { }

    private readonly StringBuilder fragment = new();
    private JsonReaderState state;
    private ArrayBufferWriter<byte>? itemBytes;
    private int index;
    private bool jsonStarted, fenceHeader, inString, escaped, finished;
    private bool processesProperty, seenArray, afterItemObject;
    private int arrayDepth = -1;

    // On a batch syntax error, retry only if the streaming reader found surplus object closers
    // between direct array members. Parsing the whole document again still enforces its envelope.
    internal static JsonDocument ParseDocument(string json)
    {
        try { return JsonDocument.Parse(json); }
        catch (JsonException)
        {
            List<int> extraClosers = [];
            new ProcessAgentBatchPreviewReader().Append(json, extraClosers);
            if (extraClosers.Count == 0) throw;
            var corrected = new StringBuilder(json.Length - extraClosers.Count);
            int start = 0;
            foreach (int offset in extraClosers)
            {
                corrected.Append(json, start, offset - start);
                start = offset + 1;
            }
            corrected.Append(json, start, json.Length - start);
            return JsonDocument.Parse(corrected.ToString());
        }
    }

    public IReadOnlyList<(int Index, ProcessAgentBatchItem Item)> Append(string delta) => Append(delta, null);

    private IReadOnlyList<(int Index, ProcessAgentBatchItem Item)> Append(string delta, List<int>? extraClosers)
    {
        if (finished || delta.Length == 0) return [];
        List<(int, ProcessAgentBatchItem)>? result = null;
        for (int offset = 0; offset < delta.Length; offset++)
        {
            if (finished) break;
            char c = delta[offset];
            if (!jsonStarted)
            {
                if (fenceHeader)
                {
                    if (c != '\n') { fragment.Append(c); continue; }
                    if (fragment.ToString().TrimEnd() is not ("```json" or "```")) { finished = true; break; }
                    fragment.Clear();
                    fenceHeader = false;
                    continue;
                }
                if (char.IsWhiteSpace(c)) continue;
                if (c == '`') { fenceHeader = true; fragment.Append(c); continue; }
                if (c is not ('{' or '[')) { finished = true; break; }
                jsonStarted = true;
            }

            if (afterItemObject)
            {
                // The item's closing brace was already consumed by Utf8JsonReader. Its next
                // non-whitespace token must be a comma or the end of this array.
                if (c == '}') { extraClosers?.Add(offset); continue; }
                if (!char.IsWhiteSpace(c)) afterItemObject = false;
            }
            fragment.Append(c);
            if (inString)
            {
                if (escaped) escaped = false;
                else if (c == '\\') escaped = true;
                else if (c == '"') inString = false;
            }
            else if (c == '"') inString = true;
            else if (c is '}' or ']')
            {
                // Every cut is on a complete structural token. An incomplete string spanning many
                // deltas is scanned only once, regardless of its size or the model's chunk size.
                try { ParseFragment(Encoding.UTF8.GetBytes(fragment.ToString()), extraClosers == null, ref result); }
                catch (JsonException) { finished = true; } // The final response preserves the raw text on a decoding error.
                fragment.Clear();
            }
        }
        return result is null ? [] : result;
    }

    private void ParseFragment(byte[] bytes, bool captureItems, ref List<(int, ProcessAgentBatchItem)>? result)
    {
        var reader = new Utf8JsonReader(bytes, isFinalBlock: false, state);
        int captureFrom = 0;
        while (reader.Read())
        {
            var token = reader.TokenType;
            var depth = reader.CurrentDepth;
            if (!seenArray && token == JsonTokenType.StartArray && (depth == 0 || (depth == 1 && processesProperty)))
            {
                arrayDepth = depth;
                seenArray = true;
            }
            if (depth == 1) processesProperty = token == JsonTokenType.PropertyName && reader.ValueTextEquals("processes"u8);
            if (arrayDepth >= 0 && depth == arrayDepth + 1)
            {
                afterItemObject = token == JsonTokenType.EndObject;
                if (!captureItems) continue;
                if (token is JsonTokenType.StartObject or JsonTokenType.StartArray)
                {
                    index++;
                    itemBytes = new();
                    captureFrom = (int)reader.TokenStartIndex;
                }
                else if (token is JsonTokenType.EndObject or JsonTokenType.EndArray)
                {
                    if (itemBytes != null)
                    {
                        itemBytes.Write(bytes.AsSpan(captureFrom, (int)reader.BytesConsumed - captureFrom));
                        Emit(itemBytes.WrittenMemory, index, ref result);
                        itemBytes = null;
                    }
                }
                else
                {
                    var start = (int)reader.TokenStartIndex;
                    Emit(bytes.AsMemory(start, (int)reader.BytesConsumed - start), ++index, ref result);
                }
            }
            if (token == JsonTokenType.EndArray && depth == arrayDepth) arrayDepth = -1;
            if (depth == 0 && token is (JsonTokenType.EndObject or JsonTokenType.EndArray)) finished = true;
        }
        itemBytes?.Write(bytes.AsSpan(captureFrom));
        state = reader.CurrentState;
    }

    private static void Emit(ReadOnlyMemory<byte> bytes, int itemIndex, ref List<(int, ProcessAgentBatchItem)>? result)
    {
        using var document = JsonDocument.Parse(bytes);
        (result ??= []).Add((itemIndex, DeepSeekOperationProcessAgent.DecodeBatchItem(document.RootElement)));
    }
}
