[zhtml5] Sound decoders for the browser build's OpenAL backend (oalsound.cpp),
where FMOD used to decode these formats. Single-file libraries, unchanged:

  dr_flac.h     v0.13.5  https://github.com/mackron/dr_libs   public domain or MIT-0
  dr_mp3.h               https://github.com/mackron/dr_libs   public domain or MIT-0
  stb_vorbis.c  v1.25    https://github.com/nothings/stb      public domain or MIT

Their implementations are compiled once, in oaldecoders.c.
