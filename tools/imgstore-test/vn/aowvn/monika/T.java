package vn.aowvn.monika;
import vn.aowvn.monika.*;
import javax.microedition.rms.RecordStore;
public class T {
  static void ok(boolean c, String m) { if (!c) throw new AssertionError(m); System.out.println("ok " + m); }
  static byte[] img(int n, int seed) { byte[] b = new byte[n]; for (int i = 0; i < n; i++) b[i] = (byte) (seed + i); return b; }
  public static void main(String[] a) throws Exception {
    java.lang.reflect.Constructor<ImgStore> c = ImgStore.class.getDeclaredConstructor(); c.setAccessible(true);
    ImgStore s = c.newInstance();
    ok(s.get("k1") == null, "rỗng ban đầu");
    s.put("k1", img(3000, 1)); s.put("k2", img(4000, 2));
    ok(java.util.Arrays.equals(s.get("k1"), img(3000, 1)), "đọc lại k1");
    s.put("big", img(20000, 3)); ok(s.get("big") == null, "ảnh >16KB không lưu");
    s.close(); ImgStore s2 = c.newInstance();
    ok(java.util.Arrays.equals(s2.get("k2"), img(4000, 2)), "còn sau khi đóng mở (mô phỏng mở app lần sau)");
    ok(java.util.Arrays.equals(s2.get("k1"), img(3000, 1)), "k1 còn");
    // hạn mức: LIMIT 80KB -> cap = 20KB, mỗi ảnh 4KB: lưu 10 ảnh thì chỉ giữ ~5 ảnh mới nhất
    s2.clear(); RecordStore.LIMIT = 80 * 1024; ImgStore s3 = c.newInstance();
    for (int i = 0; i < 10; i++) s3.put("p" + i, img(4000, i));
    ok(s3.get("p0") == null && s3.get("p4") == null, "ảnh cũ bị xóa khi vượt hạn mức");
    ok(s3.get("p9") != null && s3.get("p8") != null, "ảnh mới còn");
    int used = 0; for (String n : new String[]{"mimd"}) { RecordStore r = RecordStore.openRecordStore(n, false); for (int i = 1; i < 40; i++) try { used += r.getRecord(i).length; } catch (Exception e) {} }
    ok(used <= 20 * 1024, "dung lượng thật <= hạn mức (" + used + ")");
    // RMS quá nhỏ: tắt cache, không ném lỗi
    s3.clear(); RecordStore.LIMIT = 40 * 1024; ImgStore s4 = c.newInstance(); s4.put("x", img(1000, 1)); ok(s4.get("x") == null, "RMS nhỏ (cap<16KB) thì tắt cache, không lỗi");
    // RMS đầy thật giữa chừng: LIMIT chỉ đủ 6KB còn cap tính theo chỗ trống ban đầu
    s4.clear(); RecordStore.LIMIT = 200 * 1024; ImgStore s5 = c.newInstance(); s5.put("a", img(2000, 1));
    RecordStore.LIMIT = 4000; for (int i = 0; i < 6; i++) s5.put("f" + i, img(2000, i)); // đầy: không ném, tự xả
    s5.get("a"); ok(true, "RMS đầy không làm app lỗi");
    // hết hạn 7 ngày
    s5.clear(); RecordStore.LIMIT = 1 << 30; ImgStore s6 = c.newInstance(); s6.put("old", img(1000, 5)); s6.close();
    RecordStore ix = RecordStore.openRecordStore("mimx", false);
    for (int i = 1; i < 10; i++) try { byte[] b = ix.getRecord(i); java.io.DataInputStream in = new java.io.DataInputStream(new java.io.ByteArrayInputStream(b)); String k = in.readUTF(); int d = in.readInt(), l = in.readInt(); in.readInt();
      java.io.ByteArrayOutputStream bo = new java.io.ByteArrayOutputStream(); java.io.DataOutputStream o = new java.io.DataOutputStream(bo); o.writeUTF(k); o.writeInt(d); o.writeInt(l); o.writeInt((int)(System.currentTimeMillis()/3600000L) - 24*8);
      RecordStore.DISK.get("mimx").put(i, bo.toByteArray()); } catch (Exception e) {}
    ImgStore s7 = c.newInstance(); ok(s7.get("old") == null, "ảnh quá 7 ngày bị bỏ");
    System.out.println("ALL OK");
  }
}
