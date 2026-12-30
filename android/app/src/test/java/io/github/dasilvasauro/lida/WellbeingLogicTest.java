package io.github.dasilvasauro.lida;

import org.junit.Test;
import java.util.Collections;
import java.util.HashSet;
import java.util.Set;
import static org.junit.Assert.*;

public class WellbeingLogicTest {

    @Test
    public void testTransientSystemPackagesIgnored() {
        Set<String> imes = new HashSet<>();
        imes.add("com.custom.keyboard");

        assertTrue(WellbeingLogic.isTransientSystemPackage("com.android.systemui", imes));
        assertTrue(WellbeingLogic.isTransientSystemPackage("com.samsung.android.honeyboard", imes));
        assertTrue(WellbeingLogic.isTransientSystemPackage("com.google.android.inputmethod.latin", imes));
        assertTrue(WellbeingLogic.isTransientSystemPackage("com.custom.keyboard", imes));
        assertTrue(WellbeingLogic.isTransientSystemPackage("", imes));
        assertFalse(WellbeingLogic.isTransientSystemPackage("com.instagram.android", imes));
        assertFalse(WellbeingLogic.isTransientSystemPackage("com.zhiliaoapp.musically", imes));
    }

    @Test
    public void testDimmingProgressionAndBlock() {
        WellbeingLogic.Rule rule = new WellbeingLogic.Rule(
                "com.instagram.android",
                30,
                10,
                true,
                60,
                15,
                true
        );

        long now = 1_700_000_000_000L;
        WellbeingLogic.DimResult ok = WellbeingLogic.computeDimState(300, 300, rule, 0, now, false);
        assertEquals(WellbeingLogic.DimResult.OK, ok.state);
        assertEquals(0f, ok.alpha, 0.001f);

        WellbeingLogic.DimResult mid = WellbeingLogic.computeDimState(570, 570, rule, 0, now, false);
        assertEquals(WellbeingLogic.DimResult.DIMMING, mid.state);
        assertTrue(mid.alpha > 0.4f && mid.alpha < WellbeingLogic.MAX_DIM_ALPHA);

        WellbeingLogic.DimResult blocked = WellbeingLogic.computeDimState(600, 600, rule, 0, now, false);
        assertEquals(WellbeingLogic.DimResult.BLOCKED, blocked.state);
        assertEquals(WellbeingLogic.MAX_DIM_ALPHA, blocked.alpha, 0.001f);

        WellbeingLogic.DimResult cd = WellbeingLogic.computeDimState(0, 0, rule, now + 60_000L, now, false);
        assertEquals(WellbeingLogic.DimResult.BLOCKED, cd.state);
        assertEquals("cooldown", cd.reason);

        WellbeingLogic.DimResult sch = WellbeingLogic.computeDimState(0, 0, rule, 0, now, true);
        assertEquals(WellbeingLogic.DimResult.BLOCKED, sch.state);
        assertEquals("schedule", sch.reason);
    }

    @Test
    public void testOvernightScheduleAndSettingsGuard() {
        int[] mondayOnly = new int[]{1};
        // Terça (2) às 02:00 (120 min) ainda pertence à janela iniciada na segunda (1) às 23:00 (1380 min)
        assertTrue(WellbeingLogic.isInSchedule(120, 2, 23 * 60, 7 * 60, mondayOnly));
        // Terça às 10:00 (600 min) está fora
        assertFalse(WellbeingLogic.isInSchedule(600, 2, 23 * 60, 7 * 60, mondayOnly));
        // Mesmo dia antes do início está fora
        assertFalse(WellbeingLogic.isInSchedule(120, 1, 23 * 60, 7 * 60, mondayOnly));
        // Horário igual nunca bloqueia
        assertFalse(WellbeingLogic.isInSchedule(120, 1, 9 * 60, 9 * 60, mondayOnly));

        assertTrue(WellbeingLogic.isSensitiveSettingsWindow("com.android.settings", "com.android.settings.accessibility.AccessibilitySettings"));
        assertTrue(WellbeingLogic.isSensitiveSettingsWindow("com.samsung.android.settings", "com.samsung.android.settings.accessibility.AccessibilitySettings"));
        assertTrue(WellbeingLogic.isSensitiveSettingsWindow("com.google.android.packageinstaller", "AnyActivity"));
        assertFalse(WellbeingLogic.isSensitiveSettingsWindow("com.android.settings", "com.android.settings.wifi.WifiSettings"));
        assertFalse(WellbeingLogic.isSensitiveSettingsWindow("com.instagram.android", "AccessibilitySettings"));
    }

    @Test
    public void testDisabledRuleIsAlwaysOk() {
        WellbeingLogic.Rule rule = new WellbeingLogic.Rule("com.example.app", 1, 1, true, 30, 15, false);
        WellbeingLogic.DimResult r = WellbeingLogic.computeDimState(999, 999, rule, 0, 1000L, true);
        assertEquals(WellbeingLogic.DimResult.OK, r.state);
        assertEquals(0f, r.alpha, 0.001f);
        assertFalse(WellbeingLogic.isTransientSystemPackage("com.example.app", Collections.emptySet()));
    }
}
