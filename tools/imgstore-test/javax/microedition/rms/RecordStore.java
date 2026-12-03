package javax.microedition.rms;
import java.util.*;
public class RecordStore {
  public static final Map<String, TreeMap<Integer,byte[]>> DISK = new HashMap<>();
  static final Map<String,Integer> NEXT = new HashMap<>();
  public static int LIMIT = 1 << 30; // tổng byte tối đa mỗi kho, để thử RMS đầy
  String name; boolean open;
  public static RecordStore openRecordStore(String n, boolean create) throws RecordStoreException {
    if (!DISK.containsKey(n)) { if (!create) throw new RecordStoreException("none"); DISK.put(n, new TreeMap<>()); NEXT.put(n, 1); }
    RecordStore r = new RecordStore(); r.name = n; r.open = true; return r; }
  public static void deleteRecordStore(String n) throws RecordStoreException { if (DISK.remove(n) == null) throw new RecordStoreException("none"); NEXT.remove(n); }
  TreeMap<Integer,byte[]> m() throws RecordStoreException { if (!open) throw new RecordStoreException("closed"); return DISK.get(name); }
  public int addRecord(byte[] b, int o, int l) throws RecordStoreException {
    int used = 0; for (byte[] x : m().values()) used += x.length; if (used + l > LIMIT) throw new RecordStoreFullException();
    int id = NEXT.get(name); NEXT.put(name, id + 1); m().put(id, Arrays.copyOfRange(b, o, o + l)); return id; }
  public void deleteRecord(int id) throws RecordStoreException { if (m().remove(id) == null) throw new RecordStoreException("bad id"); }
  public byte[] getRecord(int id) throws RecordStoreException { byte[] b = m().get(id); if (b == null) throw new RecordStoreException("bad id"); return b.clone(); }
  public int getSizeAvailable() { return LIMIT; }
  public int getNumRecords() throws RecordStoreException { return m().size(); }
  public void closeRecordStore() throws RecordStoreException { open = false; }
  public RecordEnumeration enumerateRecords(Object f, Object c, boolean k) throws RecordStoreException {
    final List<Integer> ids = new ArrayList<>(m().keySet()); Collections.shuffle(ids); // thứ tự tùy ý như máy thật
    return new RecordEnumeration() { int i = 0; public boolean hasNextElement() { return i < ids.size(); } public int nextRecordId() { return ids.get(i++); } public void destroy() {} }; }
}
