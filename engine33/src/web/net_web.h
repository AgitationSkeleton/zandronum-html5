// [zhtml5] Zandronum's UDP socket in the browser: every datagram goes to the
// page (src/net/), which carries it over a WebSocket to the relay
// (relay/zandronum-relay.mjs), and the relay's replies come back here.
// network.cpp and networkshared.cpp call these in place of the socket API;
// see net_web.cpp.

#ifndef ZHTML5_NET_WEB_H
#define ZHTML5_NET_WEB_H

#ifdef __EMSCRIPTEN__

struct sockaddr;

// The one socket: a dummy descriptor (nothing is opened).
#define ZHTML5_NET_SOCKET 1000

// sendto(): hands the datagram to the page (dropped if no page is listening,
// as in single player). Returns len.
int zhtml5_net_sendto (const void *buf, int len, const struct sockaddr *to);

// recvfrom(): the next datagram the page delivered, or -1 with errno set to
// EWOULDBLOCK when there is none (a non-blocking socket's answer).
int zhtml5_net_recvfrom (void *buf, int size, struct sockaddr *from);

// gethostbyname() for NETADDRESS_s::LoadFromString: a host name gets a
// stand-in IPv4 address (100.127.x.y) that the send path turns back into the
// name, so the relay does the real lookup. Writes 4 bytes to ip; false for
// an empty name.
bool zhtml5_net_resolve (const char *name, unsigned char *ip);

#endif

#endif
