
/* Digi Kart Digitals - Attendance & Salary Rules */

(function (global) {
  "use strict";

  const money = (n) =>
    Math.round((Number(n || 0) + Number.EPSILON) * 100) / 100;

  // Fixed 30-day salary calculation
  function dailySalary(monthlySalary) {
    const salary = Number(monthlySalary);

    if (!Number.isFinite(salary) || salary < 0) {
      throw new Error("Invalid monthly salary");
    }

    return money(salary / 30);
  }

  // Employee joining in the middle of a month
  // Example: Joined on 16th = 15 eligible days
  function joiningMonthPay(monthlySalary, joiningDay) {
    const day = Number(joiningDay);

    if (!Number.isInteger(day) || day < 1 || day > 31) {
      throw new Error("Invalid joining date");
    }

    const eligibleDays = Math.max(0, 30 - day + 1);
    const perDay = dailySalary(monthlySalary);

    return {
      divisorDays: 30,
      eligibleDays,
      dailySalary: perDay,
      joiningMonthPay: money(perDay * eligibleDays)
    };
  }

  // Monthly salary calculation
  function monthlySalaryBreakdown(input) {
    const monthly = Number(input.monthlySalary || 0);
    const lopDays = Math.max(0, Number(input.approvedLopDays || 0));
    const weeklyOffDays = Math.max(0, Number(input.weeklyOffWorkedDays || 0));

    const advances = Math.max(0, Number(input.advancesDeducted || 0));
    const otherDeductions = Math.max(0, Number(input.otherDeductions || 0));

    const incentive = Math.max(0, Number(input.incentiveDisplayAmount || 0));

    // Late penalty is applied only when Admin enables it
    const penaltyEnabled = input.latePenaltyEnabled === true;

    const penalty = penaltyEnabled
      ? Math.max(0, Number(input.approvedLatePenaltyAmount || 0))
      : 0;

    const perDay = dailySalary(monthly);

    // Approved LOP only
    const basePay = money(perDay * Math.max(0, 30 - lopDays));

    // Add one day's salary for each approved weekly-off work day
    const weeklyOffExtra = money(perDay * weeklyOffDays);

    const netSalary = money(
      basePay +
      weeklyOffExtra -
      advances -
      otherDeductions -
      penalty
    );

    return {
      monthlySalary: money(monthly),
      divisorDays: 30,
      dailySalary: perDay,
      approvedLopDays: lopDays,
      basePay: basePay,
      weeklyOffWorkedDays: weeklyOffDays,
      weeklyOffExtra: weeklyOffExtra,
      advancesDeducted: money(advances),
      otherDeductions: money(otherDeductions),
      latePenaltyEnabled: penaltyEnabled,
      latePenaltyAmount: money(penalty),
      incentiveDisplayAmount: money(incentive),
      netSalary: netSalary,
      totalIncludingIncentive: money(netSalary + incentive)
    };
  }

  // Admin must explicitly enable and apply a late penalty
  function prepareLatePenalty(data) {
    if (data.adminEnabled !== true) {
      throw new Error("Late Penalty is OFF. Admin must enable it.");
    }

    const amount = Number(data.amount);

    if (!data.employeeId || !data.attendanceDate ||
        !Number.isFinite(amount) || amount <= 0) {
      throw new Error("Employee, date and valid penalty amount required.");
    }

    return {
      employee_id: data.employeeId,
      attendance_date: data.attendanceDate,
      amount: money(amount),
      reason: String(data.reason || "").trim(),
      status: "applied"
    };
  }

  global.DigiKartSalaryRules = Object.freeze({
    dailySalary,
    joiningMonthPay,
    monthlySalaryBreakdown,
    prepareLatePenalty
  });

})(typeof window !== "undefined" ? window : globalThis);
