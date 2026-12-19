package app.tally.expenses;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * A shared notebook's quarter-hour meeting (docs/specs/sync.md §6.4): at :00, :15, :30 and :45 every phone of the
 * notebook wakes for a few seconds (LanSync.meet), so phones whose Tally is closed still swap. On the same exact
 * alarms as reminders: phones' clocks agree to about a second, so their few seconds overlap. Armed while a notebook is
 * shared (LanSync.start/stop), and again after a reboot or a clock change (BootReceiver).
 */
public class LanAlarm extends BroadcastReceiver {
    static final String A_MEET = "app.tally.expenses.LAN_MEET";
    private static final int REQ = 53;
    static final long QUARTER = 15 * 60_000L;

    @Override
    public void onReceive(Context ctx, Intent in) {
        if (!A_MEET.equals(in.getAction())) return;
        LanSync lan = LanSync.get(ctx, null);
        schedule(ctx, lan.shared());
        if (!lan.shared()) return;
        PendingResult r = goAsync(); // the meeting lasts LanSync.MEET, well within a receiver's time
        lan.meet(r::finish);
    }

    static void schedule(Context ctx) { schedule(ctx, LanSync.get(ctx, null).shared()); }

    static void schedule(Context ctx, boolean on) {
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        Intent i = new Intent(ctx, LanAlarm.class).setAction(A_MEET);
        PendingIntent pi = PendingIntent.getBroadcast(ctx, REQ, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        if (on) ReminderReceiver.arm(am, nextQuarter(System.currentTimeMillis()), pi);
        else am.cancel(pi);
    }

    /** The next quarter hour after now (the same instant on every phone, whatever its time zone's whole or half hours). */
    static long nextQuarter(long now) { return (now / QUARTER + 1) * QUARTER; }
}
