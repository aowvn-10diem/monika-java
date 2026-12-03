package javax.microedition.rms;
public interface RecordEnumeration { boolean hasNextElement(); int nextRecordId() throws RecordStoreException; void destroy(); }
