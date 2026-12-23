package xyz.viosarcade.zandronum;

import android.util.Base64;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

// Online straight to the game servers (src/net/direct.js): one UDP socket per game, as the desktop
// Zandronum has, so a server sees the player's own address and no relay is needed. The page names
// servers as "host:port" (names looked up here, off the main thread); datagrams from a server go
// back to the page tagged with the name it used ("packet" events, base64).
@CapacitorPlugin(name = "ZanUdp")
public class UdpPlugin extends Plugin {
    private static final int MAX_UDP = 8448;
    private static final Pattern ADDR = Pattern.compile("^([A-Za-z0-9.-]{1,253}):(\\d{1,5})$");

    private static class Sock {
        DatagramSocket socket;
        final Map<String, Set<String>> names = new ConcurrentHashMap<>();   // "ip:port" -> the page's names for it
    }

    private final Map<Integer, Sock> socks = new ConcurrentHashMap<>();
    private final Map<String, InetAddress> resolved = new ConcurrentHashMap<>();
    private final ExecutorService sender = Executors.newSingleThreadExecutor();
    private int nextId = 1;

    @PluginMethod
    public synchronized void open(PluginCall call) {
        try {
            final int id = nextId++;
            final Sock s = new Sock();
            s.socket = new DatagramSocket();
            socks.put(id, s);
            Thread t = new Thread(() -> receive(id, s), "ZanUdp-" + id);
            t.setDaemon(true);
            t.start();
            JSObject r = new JSObject();
            r.put("id", id);
            call.resolve(r);
        } catch (Exception e) {
            call.reject("no UDP socket: " + e.getMessage());
        }
    }

    private void receive(int id, Sock s) {
        byte[] buf = new byte[MAX_UDP + 16];
        while (!s.socket.isClosed()) {
            try {
                DatagramPacket p = new DatagramPacket(buf, buf.length);
                s.socket.receive(p);
                if (p.getLength() > MAX_UDP) continue;
                Set<String> names = s.names.get(p.getAddress().getHostAddress() + ":" + p.getPort());
                if (names == null) continue;
                String data = Base64.encodeToString(buf, 0, p.getLength(), Base64.NO_WRAP);
                for (String name : names) {
                    JSObject e = new JSObject();
                    e.put("id", id);
                    e.put("addr", name);
                    e.put("data", data);
                    notifyListeners("packet", e);
                }
            } catch (Exception e) {
                if (s.socket.isClosed()) return;
            }
        }
    }

    @PluginMethod(returnType = PluginMethod.RETURN_NONE)
    public void send(PluginCall call) {
        final Sock s = socks.get(call.getInt("id", -1));
        final String addr = call.getString("addr", "");
        final String data = call.getString("data", "");
        if (s == null) return;
        final Matcher m = ADDR.matcher(addr);
        if (!m.matches()) return;
        sender.execute(() -> {
            try {
                byte[] bytes = Base64.decode(data, Base64.DEFAULT);
                int port = Integer.parseInt(m.group(2));
                if (bytes.length == 0 || bytes.length > MAX_UDP || port < 1 || port > 65535) return;
                InetAddress ip = resolved.get(m.group(1));
                if (ip == null) {
                    ip = InetAddress.getByName(m.group(1));
                    resolved.put(m.group(1), ip);
                }
                String key = ip.getHostAddress() + ":" + port;
                Set<String> names = s.names.get(key);
                if (names == null) { names = ConcurrentHashMap.newKeySet(); s.names.put(key, names); }
                if (names.size() < 8) names.add(addr);
                s.socket.send(new DatagramPacket(bytes, bytes.length, ip, port));
            } catch (Exception e) {
                // (an unreachable name or a closed socket: the engine resends, then gives up)
            }
        });
    }

    @PluginMethod
    public void close(PluginCall call) {
        Sock s = socks.remove(call.getInt("id", -1));
        if (s != null) s.socket.close();
        call.resolve();
    }

    @Override
    protected void handleOnDestroy() {
        for (Sock s : socks.values()) s.socket.close();
        socks.clear();
        sender.shutdownNow();
    }
}
