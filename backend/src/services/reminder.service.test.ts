import { ReminderService } from './reminder.service';
import { DatabaseService } from './database.service';
import { NotificationService } from './notification.service';

jest.mock('./database.service');
jest.mock('./notification.service');

const mockedQuery = DatabaseService.query as jest.Mock;
const mockedExecute = DatabaseService.execute as jest.Mock;
const mockedSend = NotificationService.send as jest.Mock;

function daysFromNow(n: number): string {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return d.toISOString();
}

function makeAssignmentRow(overrides: Partial<Record<string, any>> = {}) {
  return {
    assignment_id: 1,
    tenant_id: 10,
    course_id: 100,
    course_title: 'Sécurité incendie',
    due_date: daysFromNow(7),
    user_id: 42,
    display_name: 'Jane Doe',
    service_id: 5,
    direction_id: 2,
    ...overrides,
  };
}

describe('ReminderService.runDailyAssignmentReminders', () => {
  beforeEach(() => {
    mockedExecute.mockResolvedValue({ rowsAffected: 1 });
    mockedSend.mockResolvedValue({ id: 1, status: 'sent', channel: 'email' });
  });

  it('sends an "upcoming" reminder exactly 7 days before the due date', async () => {
    const row = makeAssignmentRow({ due_date: daysFromNow(7) });
    mockedQuery.mockImplementation((query: string) => {
      if (query.includes('FROM course_assignments')) return Promise.resolve([row]);
      if (query.includes('FROM assignment_reminders')) return Promise.resolve([]); // never sent before
      return Promise.resolve([]);
    });

    const result = await ReminderService.runDailyAssignmentReminders();

    expect(result.remindersSent).toBe(1);
    expect(result.escalationsSent).toBe(0);
    expect(mockedSend).toHaveBeenCalledTimes(1);
    expect(mockedSend.mock.calls[0][0]).toMatchObject({ userId: 42, channel: 'email' });
  });

  it('does not resend a reminder that was already recorded', async () => {
    const row = makeAssignmentRow({ due_date: daysFromNow(1) });
    mockedQuery.mockImplementation((query: string) => {
      if (query.includes('FROM course_assignments')) return Promise.resolve([row]);
      if (query.includes('FROM assignment_reminders')) return Promise.resolve([{ id: 999 }]); // already sent
      return Promise.resolve([]);
    });

    const result = await ReminderService.runDailyAssignmentReminders();

    expect(result.remindersSent).toBe(0);
    expect(mockedSend).not.toHaveBeenCalled();
  });

  it('sends an overdue reminder and escalates to the manager one day after the due date', async () => {
    const row = makeAssignmentRow({ due_date: daysFromNow(-1) });
    mockedQuery.mockImplementation((query: string) => {
      if (query.includes('FROM course_assignments')) return Promise.resolve([row]);
      if (query.includes('FROM assignment_reminders')) return Promise.resolve([]);
      if (query.includes('FROM users')) {
        return Promise.resolve([{ id: 77, display_name: 'Manager Bob' }]);
      }
      return Promise.resolve([]);
    });

    const result = await ReminderService.runDailyAssignmentReminders();

    expect(result.remindersSent).toBe(1);
    expect(result.escalationsSent).toBe(1);
    expect(mockedSend).toHaveBeenCalledTimes(2);
    const escalationCall = mockedSend.mock.calls.find((call) => call[0].userId === 77);
    expect(escalationCall).toBeDefined();
  });

  it("escalates to the learner's direct supervisor when one is assigned, instead of the generic service/direction lookup", async () => {
    const row = makeAssignmentRow({ due_date: daysFromNow(-1), supervisor_id: 88 });
    mockedQuery.mockImplementation((query: string, params: any) => {
      if (query.includes('FROM course_assignments')) return Promise.resolve([row]);
      if (query.includes('FROM assignment_reminders')) return Promise.resolve([]);
      if (query.includes('WHERE id = @supervisorId')) {
        expect(params.supervisorId).toBe(88);
        return Promise.resolve([{ id: 88, display_name: 'Direct Supervisor' }]);
      }
      if (query.includes('SELECT id, display_name FROM users') && query.includes('LIMIT 1')) {
        throw new Error('should not fall back to the service/direction lookup when supervisor_id is set');
      }
      return Promise.resolve([]);
    });

    const result = await ReminderService.runDailyAssignmentReminders();

    expect(result.escalationsSent).toBe(1);
    const escalationCall = mockedSend.mock.calls.find((call) => call[0].userId === 88);
    expect(escalationCall).toBeDefined();
  });

  it('falls back to the service/direction lookup when the learner has no assigned supervisor', async () => {
    const row = makeAssignmentRow({ due_date: daysFromNow(-1), supervisor_id: null });
    mockedQuery.mockImplementation((query: string) => {
      if (query.includes('FROM course_assignments')) return Promise.resolve([row]);
      if (query.includes('FROM assignment_reminders')) return Promise.resolve([]);
      if (query.includes('SELECT id, display_name FROM users') && query.includes('LIMIT 1')) {
        return Promise.resolve([{ id: 77, display_name: 'Manager Bob' }]);
      }
      return Promise.resolve([]);
    });

    const result = await ReminderService.runDailyAssignmentReminders();

    expect(result.escalationsSent).toBe(1);
    const escalationCall = mockedSend.mock.calls.find((call) => call[0].userId === 77);
    expect(escalationCall).toBeDefined();
  });

  it('skips escalation when no manager can be found', async () => {
    const row = makeAssignmentRow({ due_date: daysFromNow(-1) });
    mockedQuery.mockImplementation((query: string) => {
      if (query.includes('FROM course_assignments')) return Promise.resolve([row]);
      if (query.includes('FROM assignment_reminders')) return Promise.resolve([]);
      if (query.includes('FROM users')) return Promise.resolve([]); // no manager found
      return Promise.resolve([]);
    });

    const result = await ReminderService.runDailyAssignmentReminders();

    expect(result.escalationsSent).toBe(0);
    expect(mockedSend).toHaveBeenCalledTimes(1); // only the learner's overdue reminder
  });

  it('catches up a first reminder the job missed, saying how many days are left', async () => {
    const row = makeAssignmentRow({ due_date: daysFromNow(3) });
    mockedQuery.mockImplementation((query: string) => {
      if (query.includes('FROM course_assignments')) return Promise.resolve([row]);
      return Promise.resolve([]);
    });

    const result = await ReminderService.runDailyAssignmentReminders();

    expect(result.remindersSent).toBe(1);
    expect(mockedSend.mock.calls[0][0].body).toContain('Il vous reste 3 jours');
    expect(mockedSend.mock.calls[0][0].metadata.reminderType).toBe('upcoming');
  });

  it('does not email about courses late for longer than the catch-up window', async () => {
    const row = makeAssignmentRow({ due_date: daysFromNow(-30) });
    mockedQuery.mockImplementation((query: string) => {
      if (query.includes('FROM course_assignments')) return Promise.resolve([row]);
      return Promise.resolve([]);
    });

    const result = await ReminderService.runDailyAssignmentReminders();

    expect(result).toEqual({ remindersSent: 0, escalationsSent: 0 });
    expect(mockedSend).not.toHaveBeenCalled();
  });

  it('does nothing before the first reminder threshold', async () => {
    const row = makeAssignmentRow({ due_date: daysFromNow(10) });
    mockedQuery.mockImplementation((query: string) => {
      if (query.includes('FROM course_assignments')) return Promise.resolve([row]);
      return Promise.resolve([]);
    });

    const result = await ReminderService.runDailyAssignmentReminders();

    expect(result.remindersSent).toBe(0);
    expect(result.escalationsSent).toBe(0);
    expect(mockedSend).not.toHaveBeenCalled();
  });

  it("escalates an external's overdue course to their entity's referent, or to the admins without one", async () => {
    const route = (referent: boolean) =>
      mockedQuery.mockImplementation((query: string) => {
        if (query.includes('FROM course_assignments')) {
          return Promise.resolve([makeAssignmentRow({ due_date: daysFromNow(-1), role: 'externe', external_entity_id: 5, external_entity_name: 'Cabinet' })]);
        }
        if (query.includes('FROM assignment_reminders')) return Promise.resolve([]);
        if (query.includes('JOIN users r ON r.id = ee.referent_user_id')) {
          return Promise.resolve(referent ? [{ id: 2, display_name: 'Mona', role: 'manager' }] : []);
        }
        if (query.includes("role = 'admin'")) return Promise.resolve([{ id: 1, display_name: 'Admin', role: 'admin' }]);
        return Promise.resolve([]);
      });

    route(true);
    expect((await ReminderService.runDailyAssignmentReminders()).escalationsSent).toBe(1);
    let escalations = mockedSend.mock.calls.filter(([p]) => p.userId !== 42).map(([p]) => p);
    expect(escalations.map((p) => p.userId)).toEqual([2, 2]);
    expect(escalations[0].actionUrl).toContain('/my-externals?tab=active');

    mockedSend.mockClear();
    route(false);
    expect((await ReminderService.runDailyAssignmentReminders()).escalationsSent).toBe(1);
    escalations = mockedSend.mock.calls.filter(([p]) => p.userId !== 42).map(([p]) => p);
    expect(escalations.map((p) => p.userId)).toEqual([1, 1]);
    expect(escalations[0].actionUrl).toContain('/admin/externals?tab=active');
  });
});
