// [zhtml5] Desktop GLSL 1.20 converts int to float on its own ("x / 2",
// "vec3 v = 0;", "float t = 0.5 * i;"); GLSL ES 1.00, which WebGL compiles
// (gl4es passes shaders through), does not, so many mods' hardware shaders
// fail to compile in the browser. When a shader fails,
// gl_shader.cpp retries it with this pass:
//  - in a statement that plainly makes a float (a float/vec/mat declaration,
//    or an assignment to something not declared int), integer literals become
//    float literals and int variables are converted (i -> float(i),
//    an ivec2 -> vec2(...));
//  - in any other statement, integer literals become float literals unless the
//    statement deals in ints (mentions a declared int, "int", "ivec" or "for");
//  - array indices ([...]) and preprocessor lines other than #define bodies are
//    left alone.

#include <ctype.h>
#include <string.h>
#include <string>
#include <map>
#include "zstring.h"

static bool IsIdent (char c) { return isalnum ((unsigned char)c) || c == '_'; }

static const char *const IntTypes[] = { "int", "ivec2", "ivec3", "ivec4", "uint", "bool", NULL };

// Skip a comment at p (returns p if there is none).
static const char *SkipComment (const char *p)
{
	if (p[0] == '/' && p[1] == '/') { const char *q = strchr (p, '\n'); return q ? q : p + strlen (p); }
	if (p[0] == '/' && p[1] == '*') { const char *q = strstr (p + 2, "*/"); return q ? q + 2 : p + strlen (p); }
	return p;
}

// Every identifier declared with an int type (variables, parameters, uniforms),
// with its type.
static std::map<std::string, std::string> IntNames (const char *src)
{
	std::map<std::string, std::string> names;
	for (const char *p = src; *p; ++p)
	{
		const char *c = SkipComment (p);
		if (c != p) { p = c - 1; if (!*c) break; continue; }
		if (p > src && (IsIdent (p[-1]) || p[-1] == '.')) continue;
		for (int t = 0; IntTypes[t]; ++t)
		{
			size_t n = strlen (IntTypes[t]);
			if (strncmp (p, IntTypes[t], n) != 0 || IsIdent (p[n])) continue;
			const char *q = p + n;
			// int a, b = 1, c[3];
			for (;;)
			{
				while (*q == ' ' || *q == '\t') ++q;
				const char *s = q;
				while (IsIdent (*q)) ++q;
				if (q == s || isdigit ((unsigned char)*s)) break;
				names[std::string (s, q - s)] = IntTypes[t];
				// skip to the next ',' at this level, or stop at ; ) {
				int depth = 0;
				while (*q && !(depth == 0 && (*q == ',' || *q == ';' || *q == ')' || *q == '{')))
				{
					if (*q == '(' || *q == '[') depth++;
					else if (*q == ')' || *q == ']') depth--;
					++q;
				}
				if (*q != ',') break;
				// (a function's next parameter starts with a type of its own)
				const char *r = q + 1;
				while (*r == ' ' || *r == '\t' || *r == '\n') ++r;
				bool typed = false;
				for (int u = 0; IntTypes[u]; ++u)
					if (!strncmp (r, IntTypes[u], strlen (IntTypes[u])) && !IsIdent (r[strlen (IntTypes[u])])) typed = true;
				if (typed || !strncmp (r, "float", 5) || !strncmp (r, "vec", 3) || !strncmp (r, "in ", 3)) break;
				q = r;
			}
		}
	}
	return names;
}

typedef std::map<std::string, std::string> IntMap;

// The identifier starting at p (p is at its first character).
static std::string Word (const char *p, const char *e)
{
	const char *q = p;
	while (q < e && IsIdent (*q)) ++q;
	return std::string (p, q - p);
}

static bool WordStart (const char *s, const char *p)
{
	return IsIdent (*p) && !isdigit ((unsigned char)*p) && (p == s || (!IsIdent (p[-1]) && p[-1] != '.'));
}

// Does this statement deal in ints?
static bool StatementIsInt (const char *s, const char *e, const IntMap &ints)
{
	for (const char *p = s; p < e; )
	{
		if (WordStart (s, p))
		{
			std::string w = Word (p, e);
			if (w == "int" || w == "ivec2" || w == "ivec3" || w == "ivec4" || w == "uint" || w == "for" || ints.count (w))
				return true;
			p += w.size ();
		}
		else ++p;
	}
	return false;
}

// Does this statement plainly make a float: "[const] float|vecN|matN name ..."
// or "name[.xy][[i]] (=|+=|-=|*=|/=) ..." with name not an int? Returns the
// name it declares or assigns (not to be converted) in *target.
static bool StatementIsFloat (const char *s, const char *e, const IntMap &ints, bool floatfunc, std::string *target)
{
	const char *p = s;
	while (p < e && isspace ((unsigned char)*p)) ++p;
	if (p >= e || !WordStart (s, p)) return false;
	std::string w = Word (p, e);
	if (w == "const") { p += w.size (); while (p < e && isspace ((unsigned char)*p)) ++p; if (p >= e || !WordStart (s, p)) return false; w = Word (p, e); }
	static const char *const ftypes[] = { "float", "vec2", "vec3", "vec4", "mat2", "mat3", "mat4", NULL };
	for (int t = 0; ftypes[t]; ++t)
	{
		if (w != ftypes[t]) continue;
		p += w.size ();
		while (p < e && isspace ((unsigned char)*p)) ++p;
		if (p >= e || !WordStart (s, p)) return false;	// vec2(...) as an expression
		*target = Word (p, e);
		p += target->size ();
		while (p < e && isspace ((unsigned char)*p)) ++p;
		return p < e && *p == '=' && p[1] != '=';
	}
	if (w == "return")
	{
		target->clear ();
		return floatfunc;	// in a function that returns a float type
	}
	static const char *const keywords[] = { "if", "else", "while", "do", "for", "uniform", "varying", "attribute", "in", "out", "inout", "discard", "break", "continue", "precision", "#define", NULL };
	for (int k = 0; keywords[k]; ++k) if (w == keywords[k]) return false;
	if (ints.count (w)) return false;
	*target = w;
	p += w.size ();
	// .xy / [i]
	for (;;)
	{
		if (p < e && *p == '.') { ++p; while (p < e && IsIdent (*p)) ++p; continue; }
		if (p < e && *p == '[') { int d = 0; while (p < e) { if (*p == '[') d++; else if (*p == ']' && --d == 0) { ++p; break; } ++p; } continue; }
		break;
	}
	while (p < e && isspace ((unsigned char)*p)) ++p;
	if (p < e && *p == '=' && p[1] != '=') return true;
	if (p + 1 < e && strchr ("+-*/", *p) && p[1] == '=') return true;
	return false;
}

FString ZH_RelaxGLSL (const char *src)
{
	IntMap ints = IntNames (src);
	std::string out;
	bool floatfunc = false;	// in a function returning float/vecN/matN
	const char *p = src;
	while (*p)
	{
		// whitespace, comments
		if (isspace ((unsigned char)*p)) { out.push_back (*p++); continue; }
		const char *c = SkipComment (p);
		if (c != p) { out.append (p, c - p); p = c; continue; }
		// preprocessor lines: only #define bodies are converted
		if (*p == '#')
		{
			const char *q = strchr (p, '\n'); if (!q) q = p + strlen (p);
			const char *d = p + 1; while (*d == ' ' || *d == '\t') ++d;
			if (strncmp (d, "define", 6) != 0) { out.append (p, q - p); p = q; continue; }
		}
		// one statement, to the next ; { or } (or line end for #define, or a
		// comment, or a preprocessor line)
		bool define = (*p == '#');
		const char *e = p;
		while (*e && !(define ? *e == '\n' : (*e == ';' || *e == '{' || *e == '}')))
		{
			if (e[0] == '/' && (e[1] == '/' || e[1] == '*')) break;
			if (!define && e[0] == '\n')
			{
				const char *h = e + 1; while (*h == ' ' || *h == '\t') ++h;
				if (*h == '#') break;
			}
			++e;
		}
		std::string target;
		if (*e == '{')
		{
			// "type name (...) {" starts a function
			const char *f = p;
			std::string w = Word (f, e);
			if (!w.empty () && memchr (p, '(', e - p))
			{
				static const char *const types[] = { "float", "vec2", "vec3", "vec4", "mat2", "mat3", "mat4", "void", "int", "ivec2", "ivec3", "ivec4", "bool", NULL };
				for (int t = 0; types[t]; ++t)
					if (w == types[t]) floatfunc = (t < 7);
			}
		}
		bool isfloat = !define && StatementIsFloat (p, e, ints, floatfunc, &target);
		bool keep = !isfloat && StatementIsInt (p, e, ints);
		int bracket = 0;
		for (const char *c = p; c < e; ++c)
		{
			if (*c == '[') bracket++;
			else if (*c == ']') bracket--;
			if (bracket != 0) { out.push_back (*c); continue; }
			// an int variable in a float statement: convert it
			if (isfloat && WordStart (p, c))
			{
				std::string w = Word (c, e);
				const char *n = c + w.size ();
				const char *a = n; while (a < e && (*a == ' ' || *a == '\t')) ++a;
				IntMap::const_iterator it = ints.find (w);
				if (it != ints.end () && w != target && it->second != "bool" && !(a < e && *a == '('))
				{
					const std::string &t = it->second;
					out.append (t[0] == 'i' && t != "int" ? t.substr (1) : std::string ("float"));
					out.push_back ('(');
					out.append (w);
					out.push_back (')');
				}
				else out.append (w);
				c = n - 1;
				continue;
			}
			if (IsIdent (*c) && !isdigit ((unsigned char)*c))
			{
				// copy the whole identifier (so the digits in "vec2" stay)
				std::string w = Word (c, e);
				out.append (w);
				c += w.size () - 1;
				continue;
			}
			bool inconv = false;
			if (keep && isdigit ((unsigned char)*c))
			{
				// int(x * 255): the argument of a conversion to int is a float
				// expression unless it mentions an int
				const char *o = c; int d = 0;
				while (o > p && !(d == 0 && *o == '(')) { if (*o == ')') d++; else if (*o == '(') d--; --o; }
				if (*o == '(' && o - 3 >= p && !strncmp (o - 3, "int", 3) && (o - 3 == p || !IsIdent (o[-4])))
				{
					const char *z = o + 1; d = 0;
					while (z < e && !(d == 0 && *z == ')')) { if (*z == '(') d++; else if (*z == ')') d--; ++z; }
					inconv = !StatementIsInt (o + 1, z, ints);
				}
			}
			if ((!keep || inconv) && isdigit ((unsigned char)*c) && (c == src || (!IsIdent (c[-1]) && c[-1] != '.')))
			{
				const char *n = c;
				while (n < e && isdigit ((unsigned char)*n)) ++n;
				out.append (c, n - c);
				if (!(n < e && (*n == '.' || IsIdent (*n))))	// not a float already, 1e5, 0x10...
					out.append (".0");
				c = n - 1;
				continue;
			}
			out.push_back (*c);
		}
		p = e;
		if (*p && !(p[0] == '/' && (p[1] == '/' || p[1] == '*')) && *p != '\n') out.push_back (*p++);
	}
	return FString (out.c_str ());
}
