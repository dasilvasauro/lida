package io.github.dasilvasauro.lida;

import org.junit.Test;
import static org.junit.Assert.*;

public class WellbeingLogicTest {

    @Test
    public void testDimmingProgressionAndBlock() {
        WellbeingLogic.Rule rule = new WellbeingLogic.Rule(
                "com.instagram.android", 30, 10, true, 60, 15, true);

        WellbeingLogic.DimResult ok = WellbeingLogic.computeDimState(120, 300, rule, 0, 1000, false);
        assertEquals(WellbeingLogic.DimResult.OK, ok.state);
        assertEquals(0f, ok.alpha, 0.001f);

        WellbeingLogic.DimResult dimming = WellbeingLogic.computeDimState(570, 600, rule, 0, 1000, false);
        assertEquals(WellbeingLogic.DimResult.DIMMING, dimming.state);
        assertEquals(WellbeingLogic.MAX_DIM_ALPHA * 0.5f, dimming.alpha, 0.01f);

        WellbeingLogic.DimResult blocked = WellbeingLogic.computeDimState(601, 601, rule, 0, 1000, false);
        assertEquals(WellbeingLogic.DimResult.BLOCKED, blocked.state);
        assertEquals(900L, blocked.cooldownLeftSec);
    }

    @Test
    public void testCooldownActive() {
        WellbeingLogic.Rule rule = new WellbeingLogic.Rule(
                "com.google.android.youtube", 60, 20, true, 60, 10, true);
        WellbeingLogic.DimResult res = WellbeingLogic.computeDimState(0, 0, rule, 61000L, 1000L, false);
        assertEquals(WellbeingLogic.DimResult.BLOCKED, res.state);
        assertEquals("cooldown", res.reason);
        assertEquals(60L, res.cooldownLeftSec);
    }

    @Test
    public void testOvernightSchedule() {
        int[] allDays = new int[] { 0, 1, 2, 3, 4, 5, 6 };
        assertTrue(WellbeingLogic.isInSchedule(23 * 60, 2, 22 * 60, 7 * 60, allDays));
        assertTrue(WellbeingLogic.isInSchedule(2 * 60, 3, 22 * 60, 7 * 60, allDays));
        assertFalse(WellbeingLogic.isInSchedule(12 * 60, 3, 22 * 60, 7 * 60, allDays));
    }

    @Test
    public void testSensitiveSettingsDetection() {
        assertTrue(WellbeingLogic.isSensitiveSettingsWindow(
                "com.android.settings", "com.android.settings.accessibility.AccessibilitySettings"));
        assertTrue(WellbeingLogic.isSensitiveSettingsWindow(
                "com.google.android.packageinstaller", "com.android.packageinstaller.UninstallerActivity"));
        assertFalse(WellbeingLogic.isSensitiveSettingsWindow(
                "com.whatsapp", "com.whatsapp.HomeActivity"));
    }
}
