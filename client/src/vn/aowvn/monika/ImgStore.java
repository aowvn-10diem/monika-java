package vn.aowvn.monika;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.util.Hashtable;
import java.util.Vector;
import javax.microedition.rms.RecordEnumeration;
import javax.microedition.rms.RecordStore;

/**
 * Cache ảnh bền trong RMS: ảnh minh họa, icon, banner tải về một lần thì lần mở app sau đọc từ máy, không tốn mạng.
 * Hai kho: mimx (mục lục: khóa, số hiệu bản ghi dữ liệu, độ dài, giờ lưu) và mimd (nội dung ảnh). Mục lục nạp vào bộ nhớ khi dùng lần đầu.
 * Hạn mức tự co theo chỗ trống RMS của máy (tối đa 1/4 chỗ trống và 256 KB; máy S60 có RMS lớn nên được nhiều nhất, máy S40 cũ vài chục KB),
 * ảnh quá 16 KB không lưu, hết hạn mức thì xóa ảnh cũ nhất trước (vào trước ra trước), ảnh quá 7 ngày bị bỏ. Mọi lỗi RMS chỉ làm cache ngừng, app vẫn chạy.
 */
final class ImgStore {
    private static final String IDX = "mimx";
    private static final String DAT = "mimd";
    static final int MAX_ENTRY = 16 * 1024;
    private static final int CAP_MAX = 256 * 1024;
    private static final int CAP_MIN = 16 * 1024;
    private static final int TTL_HOURS = 24 * 7;

    private static final class Entry {
        String key;
        int idxId;
        int datId;
        int len;
        int hour;
    }

    private final Hashtable map = new Hashtable();
    private final Vector order = new Vector();
    private RecordStore idx;
    private RecordStore dat;
    private int bytes;
    private int cap;
    private int fails;
    private boolean ready;
    private boolean dead;

    private static int now() {
        return (int) (System.currentTimeMillis() / 3600000L);
    }

    private void init() {
        if (ready) {
            return;
        }
        ready = true;
        try {
            idx = RecordStore.openRecordStore(IDX, true);
            dat = RecordStore.openRecordStore(DAT, true);
            RecordEnumeration en = idx.enumerateRecords(null, null, false);
            Vector bad = new Vector();
            int t = now();
            while (en.hasNextElement()) {
                int id = en.nextRecordId();
                Entry e = null;
                try {
                    DataInputStream in = new DataInputStream(new ByteArrayInputStream(idx.getRecord(id)));
                    e = new Entry();
                    e.idxId = id;
                    e.key = in.readUTF();
                    e.datId = in.readInt();
                    e.len = in.readInt();
                    e.hour = in.readInt();
                } catch (Exception x) {
                    e = null;
                }
                if (e == null || t - e.hour > TTL_HOURS || map.containsKey(e.key)) {
                    bad.addElement(e == null ? (Object) new Integer(id) : (Object) e);
                    continue;
                }
                map.put(e.key, e);
                int at = order.size();
                while (at > 0 && ((Entry) order.elementAt(at - 1)).idxId > id) {
                    at--;
                }
                order.insertElementAt(e, at);
                bytes += e.len;
            }
            en.destroy();
            for (int i = 0; i < bad.size(); i++) {
                Object o = bad.elementAt(i);
                if (o instanceof Entry) {
                    drop((Entry) o);
                } else {
                    try {
                        idx.deleteRecord(((Integer) o).intValue());
                    } catch (Exception x) {
                        // bỏ qua
                    }
                }
            }
            cap = Math.min(CAP_MAX, (dat.getSizeAvailable() + bytes) / 4);
            if (cap < CAP_MIN) {
                dead = true;
            }
        } catch (Throwable e) {
            dead = true;
        }
    }

    /** Xóa một mục (cả mục lục lẫn dữ liệu) và trừ khỏi bộ đếm. */
    private void drop(Entry e) {
        map.remove(e.key);
        order.removeElement(e);
        bytes -= e.len;
        try {
            dat.deleteRecord(e.datId);
        } catch (Exception x) {
            // bản ghi đã mất: bỏ qua
        }
        try {
            idx.deleteRecord(e.idxId);
        } catch (Exception x) {
            // bỏ qua
        }
    }

    /** Ảnh đã lưu của khóa này, hoặc null. */
    synchronized byte[] get(String key) {
        init();
        if (dead) {
            return null;
        }
        Entry e = (Entry) map.get(key);
        if (e == null) {
            return null;
        }
        try {
            if (now() - e.hour > TTL_HOURS) {
                drop(e);
                return null;
            }
            byte[] b = dat.getRecord(e.datId);
            if (b != null && b.length == e.len) {
                return b;
            }
        } catch (Throwable x) {
            // rơi xuống xóa mục hỏng
        }
        drop(e);
        return null;
    }

    /** Lưu ảnh (bỏ qua nếu quá lớn, đã có, hoặc cache đã ngừng). */
    synchronized void put(String key, byte[] b) {
        init();
        if (dead || b == null || b.length == 0 || b.length > MAX_ENTRY || b.length > cap || map.containsKey(key)) {
            return;
        }
        try {
            while (bytes + b.length > cap && order.size() > 0) {
                drop((Entry) order.elementAt(0));
            }
            Entry e = new Entry();
            e.key = key;
            e.len = b.length;
            e.hour = now();
            e.datId = dat.addRecord(b, 0, b.length);
            ByteArrayOutputStream bo = new ByteArrayOutputStream();
            DataOutputStream out = new DataOutputStream(bo);
            out.writeUTF(key);
            out.writeInt(e.datId);
            out.writeInt(e.len);
            out.writeInt(e.hour);
            byte[] ib = bo.toByteArray();
            try {
                e.idxId = idx.addRecord(ib, 0, ib.length);
            } catch (Exception x) {
                dat.deleteRecord(e.datId);
                throw x;
            }
            map.put(key, e);
            order.addElement(e);
            bytes += e.len;
        } catch (Throwable x) {
            // RMS đầy hoặc bị chặn: xả nửa số ảnh, lỗi nhiều lần thì ngừng cache trong phiên này
            fails++;
            if (fails >= 3) {
                dead = true;
            } else {
                for (int i = order.size() / 2; i > 0 && order.size() > 0; i--) {
                    drop((Entry) order.elementAt(0));
                }
            }
        }
    }

    /** Xóa sạch cache ảnh (đổi máy chủ hoặc người dùng yêu cầu). */
    synchronized void clear() {
        close();
        try {
            RecordStore.deleteRecordStore(IDX);
        } catch (Exception e) {
            // chưa có
        }
        try {
            RecordStore.deleteRecordStore(DAT);
        } catch (Exception e) {
            // chưa có
        }
        map.clear();
        order.removeAllElements();
        bytes = 0;
        fails = 0;
        dead = false;
        ready = false;
    }

    /** Đóng kho khi thoát app. */
    synchronized void close() {
        try {
            if (idx != null) {
                idx.closeRecordStore();
            }
        } catch (Exception e) {
            // bỏ qua
        }
        try {
            if (dat != null) {
                dat.closeRecordStore();
            }
        } catch (Exception e) {
            // bỏ qua
        }
        idx = null;
        dat = null;
        ready = false;
        map.clear();
        order.removeAllElements();
        bytes = 0;
    }
}
