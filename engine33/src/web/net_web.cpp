// [zhtml5] Zandronum's UDP socket in the browser (net_web.h).
//
// The model is ShareDoom's net_web.c: the engine owns no WebSocket. Every
// datagram network.cpp would sendto() goes to the page:
//
//   engine -> page   Module.zhNetSend(addr, bytes)       addr "a.b.c.d:port" or "host.name:port"
//   page -> engine   write the address text (NUL-terminated) into
//                    _zhtml5_net_addr_buffer() and the datagram into
//                    _zhtml5_net_buffer(), then _zhtml5_net_recv(len)
//
// The page (src/net/) carries both over one WebSocket to the relay
// (relay/zandronum-relay.mjs), which owns one UDP socket per page. The bytes
// are exactly what the desktop engine puts on the wire (Huffman-framed by
// network.cpp), so a server cannot tell the difference.
//
// Host names never resolve here: zhtml5_net_resolve gives each name a
// stand-in address in 100.127.0.0/16 and the send path writes the name back,
// so the relay looks it up (only if it is on its allow-list).
//
// With no page listening (single player) datagrams are dropped, which is what
// an unplugged network does; nothing here blocks.

#ifdef __EMSCRIPTEN__

#include <emscripten.h>
#include <errno.h>
#include <stdio.h>
#include <string.h>
#include <stdlib.h>
#include <deque>
#include <string>
#include <vector>
#include <sys/socket.h>
#include <netinet/in.h>
#include <arpa/inet.h>

#include "doomtype.h"
#include "doomdef.h"
#include "network.h"
#include "cl_main.h"
#include "net_web.h"
#include "zhtml5.h"

// MAX_UDP_PACKET (8192) and Huffman's worst-case expansion byte, with room
#define NET_WEB_MAX_PACKET		8448
// a burst the engine has not read yet (a full update): past these, dropped
#define NET_WEB_MAX_QUEUED		4096
#define NET_WEB_MAX_BYTES		(8 << 20)

namespace {

struct Packet
{
	unsigned char ip[4];
	unsigned short port;	// network order
	std::vector<unsigned char> data;
};

std::deque<Packet> Queue;
size_t QueuedBytes;
unsigned char RecvBuffer[NET_WEB_MAX_PACKET];
char AddrBuffer[256];

// Host names given stand-in addresses: Names[i] is 100.127.(i+1 >> 8).(i+1 & 255).
std::vector<std::string> Names;

bool IsStandIn (const unsigned char *ip)
{
	return ip[0] == 100 && ip[1] == 127;
}

bool NameFor (const unsigned char *ip, std::string &name)
{
	if (!IsStandIn (ip))
		return false;
	const unsigned int i = ((ip[2] << 8) | ip[3]) - 1;
	if (i >= Names.size ())
		return false;
	name = Names[i];
	return true;
}

// "a.b.c.d:port" or "name:port" -> address (a name gets its stand-in)
bool ParseAddr (const char *text, unsigned char *ip, unsigned short *port)
{
	const char *colon = strrchr (text, ':');
	if (colon == NULL || colon == text || colon - text > 200)
		return false;
	const long p = strtol (colon + 1, NULL, 10);
	if (p <= 0 || p > 65535)
		return false;
	char host[256];
	memcpy (host, text, colon - text);
	host[colon - text] = 0;
	struct in_addr a;
	if (inet_aton (host, &a))
		memcpy (ip, &a, 4);
	else if (!zhtml5_net_resolve (host, ip))
		return false;
	*port = htons ((unsigned short)p);
	return true;
}

}	// namespace

EM_JS (void, zh_net_send, (const char *addr, const unsigned char *data, int len), {
	if (Module['zhNetSend']) Module['zhNetSend'](UTF8ToString(addr), HEAPU8.slice(data, data + len));
});

bool zhtml5_net_resolve (const char *name, unsigned char *ip)
{
	if (name == NULL || name[0] == 0 || strlen (name) > 200)
		return false;
	std::string n (name);
	for (char &c : n)
		c = (char)tolower ((unsigned char)c);
	size_t i = 0;
	while (i < Names.size () && Names[i] != n)
		i++;
	if (i == Names.size ())
	{
		if (Names.size () >= 65000)
			return false;
		Names.push_back (n);
	}
	ip[0] = 100;
	ip[1] = 127;
	ip[2] = (unsigned char)((i + 1) >> 8);
	ip[3] = (unsigned char)((i + 1) & 255);
	return true;
}

int zhtml5_net_sendto (const void *buf, int len, const struct sockaddr *to)
{
	const struct sockaddr_in *in = (const struct sockaddr_in *)to;
	const unsigned char *ip = (const unsigned char *)&in->sin_addr;
	char addr[256];
	std::string name;
	if (len <= 0 || len > NET_WEB_MAX_PACKET)
		return len;
	if (NameFor (ip, name))
		snprintf (addr, sizeof addr, "%s:%u", name.c_str (), ntohs (in->sin_port));
	else
		snprintf (addr, sizeof addr, "%u.%u.%u.%u:%u", ip[0], ip[1], ip[2], ip[3], ntohs (in->sin_port));
	zh_net_send (addr, (const unsigned char *)buf, len);
	return len;
}

int zhtml5_net_recvfrom (void *buf, int size, struct sockaddr *from)
{
	if (Queue.empty ())
	{
		errno = EWOULDBLOCK;
		return -1;
	}
	Packet &p = Queue.front ();
	struct sockaddr_in in;
	memset (&in, 0, sizeof in);
	in.sin_family = AF_INET;
	in.sin_port = p.port;
	memcpy (&in.sin_addr, p.ip, 4);
	memcpy (from, &in, sizeof in);
	const int n = (int)p.data.size () < size ? (int)p.data.size () : size;
	memcpy (buf, p.data.data (), n);
	QueuedBytes -= p.data.size ();
	Queue.pop_front ();
	return n;
}

// ---- the page's side -----------------------------------------------------------

extern "C" EMSCRIPTEN_KEEPALIVE unsigned char *zhtml5_net_buffer (void)
{
	return RecvBuffer;
}

extern "C" EMSCRIPTEN_KEEPALIVE int zhtml5_net_buffer_size (void)
{
	return NET_WEB_MAX_PACKET;
}

extern "C" EMSCRIPTEN_KEEPALIVE char *zhtml5_net_addr_buffer (void)
{
	return AddrBuffer;
}

// A datagram from AddrBuffer's address is in RecvBuffer. Returns 1 if queued.
extern "C" EMSCRIPTEN_KEEPALIVE int zhtml5_net_recv (int len)
{
	Packet p;
	AddrBuffer[sizeof AddrBuffer - 1] = 0;
	if (len <= 0 || len > NET_WEB_MAX_PACKET || !ParseAddr (AddrBuffer, p.ip, &p.port))
		return 0;
	if (Queue.size () >= NET_WEB_MAX_QUEUED || QueuedBytes + len > NET_WEB_MAX_BYTES)
		return 0;	// (a full queue drops, like a full socket buffer; the protocol asks again)
	p.data.assign (RecvBuffer, RecvBuffer + len);
	QueuedBytes += len;
	Queue.push_back (std::move (p));
	return 1;
}

// Where the engine stands, for the page: NETSTATE_* << 8 | CTS_* (cl_main.h).
// (NETSTATE_CLIENT with CTS_ACTIVE: in the game; back to NETSTATE_SINGLE after
// a disconnect, whose reason the engine has printed.)
extern "C" EMSCRIPTEN_KEEPALIVE int zhtml5_net_state (void)
{
	return (NETWORK_GetState () << 8) | (int)CLIENT_GetConnectionState ();
}

// The page is hidden: browsers stop animation frames there, and a client that
// stops sending is dropped by the server after a while (the desktop engine
// keeps playing when minimised). Hidden, the loop runs on timers at the tic
// rate; shown, on animation frames again.
int zhtml5_net_hidden;

extern "C" EMSCRIPTEN_KEEPALIVE void zhtml5_net_background (int hidden)
{
	zhtml5_net_hidden = hidden != 0;
	if (hidden)
		emscripten_set_main_loop_timing (EM_TIMING_SETTIMEOUT, 1000 / TICRATE);
	else
		emscripten_set_main_loop_timing (EM_TIMING_RAF, zhtml5_frame_interval);	// (the page's frame cap: web/webtouch.cpp)
}

#endif // __EMSCRIPTEN__
