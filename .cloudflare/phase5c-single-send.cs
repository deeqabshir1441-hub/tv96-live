using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Net.Security;
using System.Net.Sockets;
using System.Security.Authentication;
using System.Text;

// One direct connection and one HTTP/1.1 request. Used only by the benchmark runner.
public sealed class Tv96BenchmarkResponse : IDisposable
{
    private readonly TcpClient client = new TcpClient();
    private readonly Stopwatch clock = Stopwatch.StartNew();
    private readonly byte[] input = new byte[16384];
    private Stream stream;
    private int offset, available, metadataBytes;
    private bool chunked, finished, chunkTerminator;
    private long remaining = -1;

    public readonly Dictionary<string, string> Headers =
        new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
    public int StatusCode { get; private set; }
    public long ContentLength { get; private set; }

    public Tv96BenchmarkResponse(Uri target, string basic, string run, string probe)
    {
        bool local = target.Scheme == "http" && target.IsLoopback;
        if ((!local && target.Scheme != "https") || target.UserInfo.Length != 0 ||
            target.Fragment.Length != 0 ||
            !System.Text.RegularExpressions.Regex.IsMatch(basic, @"\A[A-Za-z0-9+/]+={0,2}\z") ||
            !System.Text.RegularExpressions.Regex.IsMatch(run, @"\A[0-9a-f]{32}\z") ||
            !System.Text.RegularExpressions.Regex.IsMatch(probe, @"\A[0-9a-f]{32}\z"))
            throw new IOException("Invalid benchmark request.");
        try
        {
            var pending = client.BeginConnect(target.Host, target.Port, null, null);
            using (var wait = pending.AsyncWaitHandle)
                if (!wait.WaitOne(RemainingTime())) throw new IOException("Connect timeout.");
            client.EndConnect(pending);
            stream = client.GetStream();
            stream.ReadTimeout = stream.WriteTimeout = RemainingTime();
            if (!local)
            {
                // Platform certificate and hostname validation. No callback or fallback.
                var tls = new SslStream(stream, false);
                stream = tls;
                var handshake = tls.BeginAuthenticateAsClient(target.IdnHost, null, SslProtocols.Tls12, true, null, null);
                using (var wait = handshake.AsyncWaitHandle)
                    if (!wait.WaitOne(RemainingTime())) throw new IOException("TLS timeout.");
                tls.EndAuthenticateAsClient(handshake);
            }
            var request = Encoding.ASCII.GetBytes("GET " + target.PathAndQuery + " HTTP/1.1\r\nHost: " +
                target.Authority + "\r\nConnection: close\r\nAccept-Encoding: identity\r\nAuthorization: Basic " +
                basic + "\r\nX-TV96-Benchmark-Run: " + run + "\r\nX-TV96-Benchmark-Probe: " + probe + "\r\n\r\n");
            try
            {
                stream.WriteTimeout = RemainingTime();
                stream.Write(request, 0, request.Length);
            }
            finally { Array.Clear(request, 0, request.Length); }
            ReadHeaders();
        }
        catch
        {
            Dispose();
            throw;
        }
    }

    private int RemainingTime()
    {
        int left = 15000 - (int)clock.ElapsedMilliseconds;
        if (left <= 0) throw new IOException("Benchmark deadline exceeded.");
        return left;
    }

    private bool Fill()
    {
        if (offset < available) return true;
        stream.ReadTimeout = RemainingTime();
        offset = 0;
        available = stream.Read(input, 0, input.Length);
        return available > 0;
    }

    private string Line()
    {
        var line = new StringBuilder();
        while (Fill())
        {
            int next = input[offset++];
            if (++metadataBytes > 65536 || line.Length > 8192) throw new IOException("HTTP metadata too large.");
            if (next == '\n' && line.Length != 0 && line[line.Length - 1] == '\r')
                return line.ToString(0, line.Length - 1);
            line.Append((char)next);
        }
        throw new EndOfStreamException();
    }

    private void ReadHeaders()
    {
        string[] status = Line().Split(new[] { ' ' }, 3);
        int code;
        if (status.Length < 2 || (status[0] != "HTTP/1.1" && status[0] != "HTTP/1.0") ||
            status[1].Length != 3 || !Int32.TryParse(status[1], out code) || code < 200 || code > 599)
            throw new IOException("Invalid HTTP status.");
        StatusCode = code;
        for (string line = Line(); line.Length != 0; line = Line())
        {
            int colon = line.IndexOf(':');
            if (colon < 1) throw new IOException("Invalid HTTP header.");
            string name = line.Substring(0, colon);
            string value = line.Substring(colon + 1).Trim();
            string earlier;
            Headers[name] = Headers.TryGetValue(name, out earlier) ? earlier + "," + value : value;
        }
        string transfer, length;
        if (Headers.TryGetValue("Transfer-Encoding", out transfer))
        {
            if (!String.Equals(transfer, "chunked", StringComparison.OrdinalIgnoreCase) ||
                Headers.ContainsKey("Content-Length")) throw new IOException("Unsupported response framing.");
            chunked = true;
        }
        else if (Headers.TryGetValue("Content-Length", out length))
        {
            if (!Int64.TryParse(length, NumberStyles.None, CultureInfo.InvariantCulture, out remaining) ||
                remaining < 0) throw new IOException("Invalid content length.");
        }
        ContentLength = remaining;
    }

    public int Read(byte[] buffer, int count)
    {
        RemainingTime();
        if (finished || (!chunked && remaining == 0)) return 0;
        if (chunked && remaining <= 0)
        {
            if (chunkTerminator && Line() != "") throw new IOException("Invalid chunk ending.");
            string size = Line().Split(';')[0];
            if (!Int64.TryParse(size, NumberStyles.AllowHexSpecifier, CultureInfo.InvariantCulture, out remaining) ||
                remaining < 0) throw new IOException("Invalid chunk size.");
            if (remaining == 0)
            {
                while (Line() != "") { }
                finished = true;
                return 0;
            }
            chunkTerminator = true;
        }
        if (!Fill())
        {
            if (chunked || remaining > 0) throw new EndOfStreamException();
            return 0;
        }
        int take = Math.Min(count, available - offset);
        if (remaining >= 0) take = (int)Math.Min(take, remaining);
        Buffer.BlockCopy(input, offset, buffer, 0, take);
        offset += take;
        if (remaining >= 0) remaining -= take;
        return take;
    }

    public void Dispose()
    {
        try { if (stream != null) stream.Dispose(); }
        finally { client.Close(); }
    }
}
