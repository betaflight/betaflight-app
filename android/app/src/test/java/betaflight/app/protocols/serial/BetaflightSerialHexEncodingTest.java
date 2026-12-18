package betaflight.app.protocols.serial;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertThrows;

import java.util.Locale;

import org.junit.Test;

public class BetaflightSerialHexEncodingTest {

    @Test
    public void byteArrayToHexString_emptyArray_returnsEmptyString() {
        assertEquals("", BetaflightSerialPlugin.byteArrayToHexString(new byte[0]));
        assertEquals("", BetaflightSerialPlugin.byteArrayToHexString(new byte[] {0x24, 0x58}, 0));
    }

    @Test
    public void byteArrayToHexString_matchesMspFrameExample() {
        byte[] mspFrame = new byte[] {0x24, 0x58, 0x00, 0x00, (byte) 0xfb};
        assertEquals("24580000fb", BetaflightSerialPlugin.byteArrayToHexString(mspFrame));
    }

    @Test
    public void byteArrayToHexString_prefixLength_encodesOnlyRequestedPrefix() {
        byte[] buffer = new byte[] {0x24, 0x58, 0x00, (byte) 0xfb, 0x7f, (byte) 0x80};
        assertEquals("245800fb", BetaflightSerialPlugin.byteArrayToHexString(buffer, 4));
    }

    @Test
    public void byteArrayToHexString_invalidLength_throwsIllegalArgumentException() {
        byte[] buffer = new byte[] {0x24, 0x58};
        assertThrows(
            IllegalArgumentException.class,
            () -> BetaflightSerialPlugin.byteArrayToHexString(buffer, -1)
        );
        assertThrows(
            IllegalArgumentException.class,
            () -> BetaflightSerialPlugin.byteArrayToHexString(buffer, 3)
        );
    }

    @Test
    public void byteArrayToHexString_allByteValues_matchTwoCharLowercaseHex() {
        byte[] allBytes = new byte[256];
        StringBuilder expected = new StringBuilder(512);
        for (int i = 0; i < 256; i++) {
            allBytes[i] = (byte) i;
            expected.append(String.format(Locale.ROOT, "%02x", i));
        }
        assertEquals(expected.toString(), BetaflightSerialPlugin.byteArrayToHexString(allBytes));
    }
}
