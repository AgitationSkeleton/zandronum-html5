// [zhtml5] Account login (SRP, network/srp.cpp) needs OpenSSL's big numbers,
// which the browser build does not have yet. Until it does, these stand in:
// a login attempt fails cleanly ("Username problem") and everything else in
// online play works without an account, as it does for most servers.

#include <stddef.h>
#include "network/srp.h"

void CALL_CONV srp_random_seed( const unsigned char * random_data, int data_length )
{
}

void CALL_CONV srp_create_salted_verification_key( SRP_HashAlgorithm alg,
                                                   SRP_NGType ng_type, const char * username,
                                                   const unsigned char * password, int len_password,
                                                   const unsigned char ** bytes_s, int * len_s,
                                                   const unsigned char ** bytes_v, int * len_v,
                                                   const char * n_hex, const char * g_hex )
{
	*bytes_s = NULL; *len_s = 0;
	*bytes_v = NULL; *len_v = 0;
}

struct SRPVerifier * CALL_CONV srp_verifier_new( SRP_HashAlgorithm alg, SRP_NGType ng_type, const char * username,
                                                 const unsigned char * bytes_s, int len_s,
                                                 const unsigned char * bytes_v, int len_v,
                                                 const unsigned char * bytes_A, int len_A,
                                                 const unsigned char ** bytes_B, int * len_B,
                                                 const char * n_hex, const char * g_hex,
                                                 int rfc5054_compat )
{
	*bytes_B = NULL; *len_B = 0;
	return NULL;
}

void CALL_CONV srp_verifier_delete( struct SRPVerifier * ver ) {}
int CALL_CONV srp_verifier_is_authenticated( struct SRPVerifier * ver ) { return 0; }
const char * CALL_CONV srp_verifier_get_username( struct SRPVerifier * ver ) { return ""; }
const unsigned char * CALL_CONV srp_verifier_get_session_key( struct SRPVerifier * ver, int * key_length ) { if (key_length) *key_length = 0; return NULL; }
int CALL_CONV srp_verifier_get_session_key_length( struct SRPVerifier * ver ) { return 0; }
void CALL_CONV srp_verifier_verify_session( struct SRPVerifier * ver, const unsigned char * user_M, const unsigned char ** bytes_HAMK ) { *bytes_HAMK = NULL; }

struct SRPUser * CALL_CONV srp_user_new( SRP_HashAlgorithm alg, SRP_NGType ng_type, const char * username,
                                         const unsigned char * bytes_password, int len_password,
                                         const char * n_hex, const char * g_hex,
                                         int rfc5054_compat )
{
	return NULL;
}

void CALL_CONV srp_user_delete( struct SRPUser * usr ) {}
int CALL_CONV srp_user_is_authenticated( struct SRPUser * usr ) { return 0; }
const char * CALL_CONV srp_user_get_username( struct SRPUser * usr ) { return ""; }
const unsigned char * CALL_CONV srp_user_get_session_key( struct SRPUser * usr, int * key_length ) { if (key_length) *key_length = 0; return NULL; }
int CALL_CONV srp_user_get_session_key_length( struct SRPUser * usr ) { return 0; }

void CALL_CONV srp_user_start_authentication( struct SRPUser * usr, const char ** username,
                                              const unsigned char ** bytes_A, int * len_A )
{
	*username = NULL;
	*bytes_A = NULL; *len_A = 0;
}

void CALL_CONV srp_user_process_challenge( struct SRPUser * usr,
                                           const unsigned char * bytes_s, int len_s,
                                           const unsigned char * bytes_B, int len_B,
                                           const unsigned char ** bytes_M, int * len_M )
{
	*bytes_M = NULL; *len_M = 0;
}

void CALL_CONV srp_user_verify_session( struct SRPUser * usr, const unsigned char * bytes_HAMK ) {}
