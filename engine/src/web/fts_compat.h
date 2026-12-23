// [zhtml5] A small fts(3) for the browser build: Emscripten's libc (musl) has
// none. Just what cmdlib.cpp and resourcefiles/file_directory.cpp use:
// fts_open/fts_read/fts_set(FTS_SKIP)/fts_close, pre-order, FTS_D and FTS_F
// entries (and FTS_DP after a folder's contents), following symlinks.

#ifndef FTS_COMPAT_H
#define FTS_COMPAT_H

#include <dirent.h>
#include <string.h>
#include <stdlib.h>
#include <sys/stat.h>
#include <string>
#include <vector>

#define FTS_LOGICAL	0x0002
#define FTS_D		1
#define FTS_DP		6
#define FTS_F		8
#define FTS_NS		10
#define FTS_SKIP	4

struct FTSENT
{
	unsigned short fts_info;
	short fts_level;
	char *fts_path;
	char *fts_name;
	struct stat *fts_statp;
	// (private)
	std::string path_;
	struct stat stat_;
	bool skip_;
};

struct FTS
{
	struct Item { std::string path; int level; bool post; };
	std::vector<Item> stack;
	FTSENT cur;
};

static inline FTS *fts_open(char * const *argv, int options, int (*compar)(const FTSENT **, const FTSENT **))
{
	FTS *fts = new FTS;
	std::vector<FTS::Item> roots;
	for (int i = 0; argv[i] != NULL; ++i)
		roots.push_back({ argv[i], 0, false });
	for (size_t i = roots.size(); i-- > 0; )
		fts->stack.push_back(roots[i]);
	fts->cur.skip_ = false;
	fts->cur.fts_info = 0;
	return fts;
}

static inline FTSENT *fts_read(FTS *fts)
{
	// Entering a folder that was not skipped: push its contents.
	if (fts->cur.fts_info == FTS_D && !fts->cur.skip_)
	{
		std::string dir = fts->cur.path_;
		int level = fts->cur.fts_level;
		fts->stack.push_back({ dir, level, true });
		std::vector<std::string> names;
		if (DIR *d = opendir(dir.c_str()))
		{
			while (struct dirent *e = readdir(d))
			{
				if (strcmp(e->d_name, ".") != 0 && strcmp(e->d_name, "..") != 0)
					names.push_back(e->d_name);
			}
			closedir(d);
		}
		for (size_t i = names.size(); i-- > 0; )
		{
			std::string p = dir;
			if (p.empty() || p.back() != '/') p += '/';
			fts->stack.push_back({ p + names[i], level + 1, false });
		}
	}
	if (fts->stack.empty())
		return NULL;

	FTS::Item item = fts->stack.back();
	fts->stack.pop_back();
	FTSENT &ent = fts->cur;
	ent.path_ = item.path;
	ent.fts_path = &ent.path_[0];
	size_t slash = ent.path_.find_last_of('/');
	ent.fts_name = ent.fts_path + (slash == std::string::npos || slash + 1 == ent.path_.size() ? 0 : slash + 1);
	ent.fts_level = (short)item.level;
	ent.fts_statp = &ent.stat_;
	ent.skip_ = false;
	if (stat(ent.fts_path, &ent.stat_) != 0)
		ent.fts_info = FTS_NS;
	else if (S_ISDIR(ent.stat_.st_mode))
		ent.fts_info = item.post ? FTS_DP : FTS_D;
	else
		ent.fts_info = FTS_F;
	return &ent;
}

static inline int fts_set(FTS *fts, FTSENT *ent, int instr)
{
	if (instr == FTS_SKIP)
		ent->skip_ = true;
	return 0;
}

static inline int fts_close(FTS *fts)
{
	delete fts;
	return 0;
}

#endif
