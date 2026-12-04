# Original vector-like truck icon, rasterized without additional packages.
import struct,zlib
for size,name in [(192,'icon-192.png'),(512,'icon-512.png'),(512,'icon-maskable.png')]:
 rows=[]
 for y in range(size):
  row=bytearray()
  for x in range(size):
   xx=x/size; yy=y/size;c=(18,60,54)
   if .22<xx<.57 and .33<yy<.59:c=(228,238,181)
   if .59<xx<.76 and .40<yy<.59:c=(228,238,181)
   if .63<xx<.73 and .43<yy<.49:c=(18,60,54)
   if any((xx-cx)**2+(yy-.63)**2<.048**2 for cx in [.32,.66]):c=(228,238,181)
   if .22<xx<.77 and .71<yy<.73:c=(107,159,127)
   row.extend(c)
  rows.append(b'\x00'+row)
 def chunk(t,d):return struct.pack('>I',len(d))+t+d+struct.pack('>I',zlib.crc32(t+d))
 with open('icons/'+name,'wb') as f:f.write(b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>IIBBBBB',size,size,8,2,0,0,0))+chunk(b'IDAT',zlib.compress(b''.join(rows)))+chunk(b'IEND',b''))
