import { BaseModel } from './BaseModel';

class PaymentModel extends BaseModel {
  constructor() {
    super('payments');
  }

  async safeCreate(data: any): Promise<any> {
    return await this.create(data);
  }

  async safeFind(query: any = {}): Promise<any[]> {
    return await this.find(query);
  }

  async safeFindById(id: string): Promise<any | null> {
    return await this.findById(id);
  }

  async safeFindOne(query: any): Promise<any | null> {
    return await this.findOne(query);
  }

  async safeFindByIdAndUpdate(id: string, update: any): Promise<any | null> {
    return await this.findByIdAndUpdate(id, update);
  }

  async safeFindByIdAndDelete(id: string): Promise<boolean> {
    await this.deleteOne({ _id: id });
    return true;
  }
}

export default new PaymentModel();
